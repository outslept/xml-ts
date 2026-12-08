# xml

Zero-dependency, runtime-agnostic XML serializer for JavaScript and TypeScript.

- Plain objects in, XML string out. Attributes, text, CDATA and repeated elements are expressed with a few reserved keys.
- Strict by design: invalid names, characters, numbers, unsupported values and circular references throw a typed error instead of producing broken XML.
- Optional pretty printing and XML declaration.

## Usage

```ts
import { renderXML } from "xml";

const xml = renderXML(
  {
    rss: {
      "@version": "2.0",
      channel: {
        title: "Feed",
        link: "https://example.com",
        item: [
          { title: "First", description: { $cdata: "Some <b>HTML</b>" } },
          { title: "Second", "@featured": true, "@draft": undefined },
        ],
      },
    },
  },
  { declaration: true, indent: true },
);
```

Output:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Feed</title>
    <link>https://example.com</link>
    <item>
      <title>First</title>
      <description><![CDATA[Some <b>HTML</b>]]></description>
    </item>
    <item featured="true">
      <title>Second</title>
    </item>
  </channel>
</rss>
```

## Syntax

| Input                                            | Output                         |
| ------------------------------------------------ | ------------------------------ |
| `{ tag: "text" }`                                | `<tag>text</tag>`              |
| `{ tag: 42 }` or `{ tag: true }`                 | `<tag>42</tag>`                |
| `{ tag: "" }`                                    | `<tag></tag>`                  |
| `{ tag: null }` or `{ tag: {} }`                 | `<tag/>`                       |
| `{ tag: undefined }`                             | _(omitted)_                    |
| `{ tag: [1, 2] }`                                | `<tag>1</tag><tag>2</tag>`     |
| `[{ a: 1 }, { b: 2 }, { a: 3 }]`                 | `<a>1</a><b>2</b><a>3</a>`     |
| `{ tag: { "@id": 1, $text: "hi" } }`             | `<tag id="1">hi</tag>`         |
| `{ tag: { $attr: { id: 1, skip: undefined } } }` | `<tag id="1"/>`                |
| `{ tag: { $cdata: "1 < 2" } }`                   | `<tag><![CDATA[1 < 2]]></tag>` |

Inside an element, keys have these meanings:

| Key       | Meaning                                                               |
| --------- | --------------------------------------------------------------------- |
| `@name`   | An attribute named `name`.                                            |
| `$attr`   | An object of attributes. `null` and `undefined` are ignored.          |
| `$text`   | Text content.                                                         |
| `$cdata`  | A CDATA section. `]]>` inside the value is split across two sections. |
| any other | A child element.                                                      |

Attributes whose value is `null` or `undefined` are skipped. Names starting with `$` or `@` are reserved, so they are rejected outside an element rather than rendered as tags.

## Options

```ts
renderXML(node, {
  // true = 2 spaces, number = N spaces (integer, 0-16),
  // string = custom indent made of spaces and tabs (e.g. "\t").
  // false, 0 and "" produce a single line.
  indent: true,

  // true = <?xml version="1.0" encoding="UTF-8"?>
  // or { version?: string, encoding?: string, standalone?: boolean | "yes" | "no" }
  declaration: { encoding: "UTF-8", standalone: true },
});
```

Invalid options throw: a bad `indent` number raises `RangeError`, and a bad `indent` string or `declaration` field raises `TypeError`.

## Errors

`renderXML` never writes output that is not well-formed XML 1.0. Input that cannot be represented throws `XMLRenderError`:

```ts
import { renderXML, XMLRenderError } from "xml";

try {
  renderXML({ a: { b: Number.NaN } });
} catch (error) {
  if (error instanceof XMLRenderError) {
    console.error(error.message); // cannot render the non-finite number NaN (at a/b)
    console.error(error.path); // ["a", "b"]
  }
}
```

`error.path` lists the element names from the root to the failing element. The following inputs are rejected:

- element or attribute names that are not valid XML 1.0 names, which also prevents markup injection through keys;
- characters XML 1.0 cannot represent (most control characters, `U+FFFE`, `U+FFFF`, unpaired surrogates);
- `NaN` and `Infinity`;
- functions, symbols, bigints, `Date`, `Map`, `Set`, `RegExp` and class instances (only plain objects, arrays and primitives are rendered; convert other values yourself, for example with `date.toISOString()`);
- duplicate attributes, for example `$attr: { id: 1 }` together with `"@id": 2`;
- a `$attr` that is not a plain object;
- circular references. The same object used in two places without a cycle is fine.

Deeply nested input is rendered recursively, so an extremely deep tree can still raise the engine's own stack `RangeError`.

## Escaping

Text escapes `&`, `<`, `>`, `"`, `'` and carriage returns (as `&#13;`). Attribute values additionally escape tabs and newlines (as `&#9;` and `&#10;`), so they survive a round trip through an XML parser.

## Utilities

```ts
import { escapeXML } from "xml";

escapeXML(`a & b < c > "d" 'e'`);
// => "a &amp; b &lt; c &gt; &quot;d&quot; &apos;e&apos;"
```

`xml` is also exported as an alias of `renderXML`. There is no default export.

## Types

`XMLNode`, `XMLObject`, `XMLPrimitive`, `XMLDeclaration` and `RenderXMLOptions` are exported. Input types accept `readonly` arrays and objects.

## Benchmarks

`renderXML` was compared with `fast-xml-parser`, `jstoxml`, `xml`, `xmlbuilder2` and `xml2js` on an RSS-like feed of 10, 1 000 and 10 000 items. Two workloads were used: `escaped` (special characters and CDATA) and `plain` (no characters that need escaping). Library versions are the ones in `pnpm-lock.yaml`.

Before timing, every library's output is parsed by one reference parser and compared with the expected document, so only libraries that produce an equivalent document are measured. Outputs are not always byte-identical: `jstoxml`, `xmlbuilder2` and `xml2js` do not escape quotes in text, `xml2js` has no CDATA and writes escaped text instead, and the XML declarations differ.

| Library         | Median | Range       |
| --------------- | ------ | ----------- |
| fast-xml-parser | 1.8x   | 1.3x – 2.0x |
| xml             | 1.6x   | 1.0x – 3.9x |
| jstoxml         | 1.9x   | 1.5x – 2.8x |
| xml2js          | 2.4x   | 2.0x – 5.5x |
| xmlbuilder2     | 6.5x   | 4.5x – 9.6x |

Run it yourself:

```sh
pnpm bench
pnpm bench --reverse
pnpm bench --only="renderXML|fast-xml"
```

## License

MIT
