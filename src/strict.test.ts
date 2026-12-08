import { expect, test } from "vite-plus/test";
import { escapeXML, renderXML, XMLRenderError, type XMLNode } from "./xml.ts";

/** Bypasses the static types to feed the renderer values the types forbid. */
const loose = (value: unknown): never => value as never;

/** Runs `fn` and returns the XMLRenderError it throws; fails if it does not throw. */
function renderError(fn: () => unknown): XMLRenderError {
  try {
    fn();
  } catch (error) {
    if (error instanceof XMLRenderError) return error;
    throw error;
  }
  throw new Error("expected an XMLRenderError, but nothing was thrown");
}

test("module exports", async () => {
  const mod = await import("./xml.ts");
  expect(mod.xml).toBe(mod.renderXML);
  expect("default" in mod).toBe(false);
});

test("XMLRenderError carries the element path", () => {
  const error = renderError(() => renderXML({ a: { b: Number.NaN } }));
  expect(error).toBeInstanceOf(Error);
  expect(error.name).toBe("XMLRenderError");
  expect(error.path).toEqual(["a", "b"]);
  expect(error.message).toBe("cannot render the non-finite number NaN (at a/b)");

  const root = renderError(() => renderXML(Number.NaN));
  expect(root.path).toEqual([]);
  expect(root.message).toBe("cannot render the non-finite number NaN");
});

test.each(["a", "A", "_a", "ns:tag", "a-b.c1", "é", "日本語", "\u{10000}x"])(
  "accepts the element name %j",
  (name) => {
    expect(renderXML({ [name]: null })).toBe(`<${name}/>`);
  },
);

test.each(["", "1a", "-a", ".a", "a b", "a>b", "a<b", "a/b", "a=b", 'a"b', "a\nb", "\u00D7"])(
  "rejects the element name %j",
  (name) => {
    const error = renderError(() => renderXML({ [name]: 1 }));
    expect(error.message).toContain("invalid element name");
  },
);

test("markup cannot be injected through names", () => {
  expect(() => renderXML({ "a><b": 1 })).toThrow(XMLRenderError);
  expect(() => renderXML({ a: { "@x y": 1 } })).toThrow(XMLRenderError);
  expect(() => renderXML({ a: { $attr: { 'x"y': 1 } } })).toThrow(XMLRenderError);
});

test("rejects attribute names and reports the element", () => {
  for (const name of ["x y", "1x", "", "x=y"]) {
    const error = renderError(() => renderXML({ a: { [`@${name}`]: 1 } }));
    expect(error.message).toBe(`invalid attribute name ${JSON.stringify(name)} (at a)`);
  }
  expect(renderXML({ a: { "@xml:lang": "en" } })).toBe('<a xml:lang="en"/>');
});

test("reserved keys outside an element are rejected with a hint", () => {
  expect(() => renderXML({ $text: "x" })).toThrow(/reserved/);
  expect(() => renderXML({ $attr: { a: 1 } })).toThrow(/reserved/);
  expect(() => renderXML({ "@a": 1 })).toThrow(/reserved/);
  expect(() => renderXML({ a: { $text: "x", b: { "@c": 1 } } })).not.toThrow();
});

test("$attr is validated, null and undefined are ignored", () => {
  expect(renderXML({ a: { $attr: undefined } })).toBe("<a/>");
  expect(renderXML({ a: { $attr: loose(null) } })).toBe("<a/>");
  expect(() => renderXML({ a: { $attr: loose([1]) } })).toThrow("$attr must be a plain object");
  expect(() => renderXML({ a: { $attr: loose("x") } })).toThrow("$attr must be a plain object");
});

test("duplicate attributes are rejected, empty ones do not count", () => {
  const error = renderError(() => renderXML({ a: { $attr: { id: 1 }, "@id": 2 } }));
  expect(error.message).toBe('duplicate attribute "id" (at a)');
  expect(renderXML({ a: { $attr: { id: undefined }, "@id": 2 } })).toBe('<a id="2"/>');
  expect(renderXML({ a: { "@x": 1, $attr: { y: 2 }, "@z": 3 } })).toBe('<a x="1" y="2" z="3"/>');
});

test("escaping differs between text and attribute values", () => {
  expect(escapeXML("a\rb")).toBe("a&#13;b");
  expect(renderXML({ a: "x\ry" })).toBe("<a>x&#13;y</a>");
  expect(renderXML({ a: "1\t2\n3" })).toBe("<a>1\t2\n3</a>");
  expect(renderXML({ a: { "@v": "1\n2\t3\r4" } })).toBe('<a v="1&#10;2&#9;3&#13;4"/>');
  expect(renderXML({ a: { "@q": `"it's"` } })).toBe('<a q="&quot;it&apos;s&quot;"/>');
});

const INVALID_CHARS = [
  { char: "\u0000", code: "0000" },
  { char: "\u0008", code: "0008" },
  { char: "\u000B", code: "000B" },
  { char: "\u000C", code: "000C" },
  { char: "\u000E", code: "000E" },
  { char: "\u001F", code: "001F" },
  { char: "\uFFFE", code: "FFFE" },
  { char: "\uFFFF", code: "FFFF" },
  { char: "\uD800", code: "D800" },
  { char: "\uDBFF", code: "DBFF" },
  { char: "\uDC00", code: "DC00" },
  { char: "\uDFFF", code: "DFFF" },
];

test.each(INVALID_CHARS)("rejects U+$code in text, attributes and CDATA", ({ char, code }) => {
  const value = `a${char}b`;
  const expected = new RegExp(`U\\+${code}`);
  expect(() => renderXML({ a: value })).toThrow(expected);
  expect(() => renderXML(value)).toThrow(expected);
  expect(() => renderXML({ a: { "@v": value } })).toThrow(expected);
  expect(() => renderXML({ a: { $text: value } })).toThrow(expected);
  expect(() => renderXML({ a: { $cdata: value } })).toThrow(expected);
});

test("accepts every kind of valid character", () => {
  expect(renderXML({ a: "tab\there\nline\r\n 😀 \uFFFD \u{10FFFF}" })).toBe(
    "<a>tab\there\nline&#13;\n 😀 \uFFFD \u{10FFFF}</a>",
  );
  // A reversed surrogate pair is two lone surrogates.
  expect(() => renderXML({ a: "\uDE00\uD83D" })).toThrow(XMLRenderError);
});

test.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
  "rejects the non-finite number %s",
  (value) => {
    expect(() => renderXML({ a: value })).toThrow(/non-finite/);
    expect(() => renderXML({ a: { "@v": value } })).toThrow(/non-finite/);
    expect(() => renderXML({ a: { $text: value } })).toThrow(/non-finite/);
    expect(() => renderXML([1, value])).toThrow(/non-finite/);
  },
);

test("numbers are written with String()", () => {
  expect(renderXML({ a: -0 })).toBe("<a>0</a>");
  expect(renderXML({ a: 1e21 })).toBe("<a>1e+21</a>");
});

class Point {
  x = 1;
}

test.each([
  ["a function", () => 1],
  ["a symbol", Symbol("s")],
  ["a bigint", 10n],
  ["a Date", new Date(0)],
  ["a Map", new Map([["a", 1]])],
  ["a Set", new Set([1])],
  ["a RegExp", /x/],
  ["a class instance", new Point()],
])("rejects %s", (_label, value) => {
  expect(() => renderXML({ a: loose(value) })).toThrow(XMLRenderError);
  expect(() => renderXML({ a: [loose(value)] })).toThrow(XMLRenderError);
  expect(() => renderXML({ a: { "@v": loose(value) } })).toThrow(XMLRenderError);
  expect(() => renderXML(loose(value))).toThrow(XMLRenderError);
});

test("objects without a prototype are plain objects", () => {
  const bare = Object.assign(Object.create(null) as object, { a: 1 });
  expect(renderXML(loose(bare))).toBe("<a>1</a>");
});

test("detects circular references", () => {
  const self: Record<string, unknown> = {};
  self["self"] = self;
  const objectCycle = renderError(() => renderXML(loose(self)));
  expect(objectCycle.message).toBe("circular reference (at self)");

  const loop: XMLNode[] = [];
  loop.push(loop);
  expect(() => renderXML(loop)).toThrow(/circular reference/);

  const inner: Record<string, unknown> = {};
  inner["a"] = [inner];
  expect(() => renderXML(loose(inner))).toThrow(/circular reference/);
});

test("the same object may appear twice without being a cycle", () => {
  const shared = { x: 1 };
  expect(renderXML({ a: shared, b: shared })).toBe("<a><x>1</x></a><b><x>1</x></b>");
  const items = [1, 2];
  expect(renderXML({ a: items, b: items })).toBe("<a>1</a><a>2</a><b>1</b><b>2</b>");
});

test("arrays are flattened and skip empty items", () => {
  expect(renderXML({ a: [[1, 2], [3]] })).toBe("<a>1</a><a>2</a><a>3</a>");
  expect(renderXML({ a: [null, undefined, 1] })).toBe("<a/><a>1</a>");
  expect(renderXML(["a", 1, null, undefined])).toBe("a1");
  expect(renderXML(["a", "b"], { indent: true })).toBe("a\nb");
});

test("handles very large arrays", () => {
  const items = Array.from({ length: 200_000 }, (_, index) => index);
  const output = renderXML({ a: items });
  expect(output.startsWith("<a>0</a><a>1</a>")).toBe(true);
  expect(output.endsWith("<a>199999</a>")).toBe(true);
  expect(renderXML(items).length).toBeGreaterThan(200_000);
});

test("mixed content", () => {
  expect(renderXML({ a: { $text: "hi", b: 1 } })).toBe("<a>hi<b>1</b></a>");
  expect(renderXML({ a: { $text: "hi", b: 1 } }, { indent: true })).toBe(
    "<a>\n  hi\n  <b>1</b>\n</a>",
  );
  expect(renderXML({ a: { $text: "", b: 1 } }, { indent: true })).toBe("<a>\n  <b>1</b>\n</a>");
  expect(renderXML({ a: { "@id": 1, b: "x" } })).toBe('<a id="1"><b>x</b></a>');
  expect(renderXML({ a: { $text: "x", $cdata: "y" } })).toBe("<a>x<![CDATA[y]]></a>");
  expect(renderXML({ a: { $text: null, $cdata: undefined } })).toBe("<a/>");
});

test("attribute and text values must be scalars", () => {
  expect(() => renderXML({ a: { "@x": loose({ y: 1 }) } })).toThrow(/unsupported value/);
  expect(() => renderXML({ a: { $text: loose({}) } })).toThrow(/unsupported value/);
  expect(() => renderXML({ a: { $text: loose([]) } })).toThrow(/unsupported value/);
});

test("pretty-printed document", () => {
  const feed = {
    rss: {
      "@version": "2.0",
      channel: {
        title: "A & B",
        item: [{ title: "One", link: null }, { title: "Two" }],
      },
    },
  };
  expect(renderXML(feed, { indent: true, declaration: true })).toBe(
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<rss version="2.0">',
      "  <channel>",
      "    <title>A &amp; B</title>",
      "    <item>",
      "      <title>One</title>",
      "      <link/>",
      "    </item>",
      "    <item>",
      "      <title>Two</title>",
      "    </item>",
      "  </channel>",
      "</rss>",
    ].join("\n"),
  );
});

test("indent option validation", () => {
  for (const value of [false, 0, ""]) {
    expect(renderXML({ a: { b: 1 } }, { indent: value })).toBe("<a><b>1</b></a>");
  }
  expect(renderXML({ a: { b: 1 } }, { indent: 16 })).toBe(`<a>\n${" ".repeat(16)}<b>1</b>\n</a>`);
  for (const value of [-1, 1.5, 17, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => renderXML({ a: 1 }, { indent: value })).toThrow(RangeError);
  }
  for (const value of ["  x", "\n", "<b>", " \n"]) {
    expect(() => renderXML({ a: 1 }, { indent: value })).toThrow(TypeError);
  }
  expect(() => renderXML({ a: 1 }, { indent: {} as unknown as number })).toThrow(TypeError);
});

test("declaration option validation", () => {
  expect(renderXML(undefined, { declaration: true })).toBe(
    '<?xml version="1.0" encoding="UTF-8"?>',
  );
  expect(renderXML(undefined, { declaration: {} })).toBe('<?xml version="1.0" encoding="UTF-8"?>');
  expect(renderXML(undefined, { declaration: { version: "1.1", standalone: "yes" } })).toBe(
    '<?xml version="1.1" encoding="UTF-8" standalone="yes"?>',
  );
  expect(renderXML(undefined, { declaration: { standalone: "no" } })).toBe(
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>',
  );
  for (const version of ["2.0", "1", "1.", '1.0" x="', ""]) {
    expect(() => renderXML(undefined, { declaration: { version } })).toThrow(TypeError);
  }
  for (const encoding of ["", "a b", 'x"', "1abc", "utf<8"]) {
    expect(() => renderXML(undefined, { declaration: { encoding } })).toThrow(TypeError);
  }
  expect(() =>
    renderXML(undefined, { declaration: { standalone: "maybe" as unknown as "yes" } }),
  ).toThrow(TypeError);
});
