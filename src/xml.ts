/**
 * Minimal XML 1.0 serializer for plain JavaScript values.
 *
 * Objects map to elements, arrays repeat the element, and the reserved keys
 * `$attr`, `@name`, `$text` and `$cdata` describe attributes and content.
 *
 * @module
 */

/** A value that can be written as element text or as an attribute value. */
export type XMLPrimitive = string | number | boolean | null | undefined;

/**
 * An element description. Keys starting with `@` are attributes, `$attr`
 * holds more attributes, `$text` and `$cdata` are inline content and every
 * other key is a child element.
 */
export interface XMLObject {
  readonly [key: `@${string}`]: XMLPrimitive;
  readonly $attr?: Readonly<Record<string, XMLPrimitive>> | undefined;
  readonly $text?: XMLPrimitive;
  readonly $cdata?: string | undefined;
  readonly [tag: string]: XMLNode;
}

/** Anything {@link renderXML} accepts. */
export type XMLNode = XMLPrimitive | XMLObject | readonly XMLNode[];

/** Contents of the `<?xml ... ?>` declaration. */
export interface XMLDeclaration {
  /** XML version, `1.x`. Defaults to `"1.0"`. */
  version?: string | undefined;
  /** Declared encoding name. Defaults to `"UTF-8"`. */
  encoding?: string | undefined;
  /** The `standalone` pseudo-attribute. Omitted when `undefined`. */
  standalone?: boolean | "yes" | "no" | undefined;
}

/** Options for {@link renderXML}. */
export interface RenderXMLOptions {
  /**
   * Pretty-printing. `true` is two spaces, a number is that many spaces
   * (integer, 0 to 16), a string must consist of spaces and tabs only.
   * `false`, `0` and `""` produce a single line.
   */
  indent?: boolean | number | string | undefined;
  /** Emit an XML declaration. `true` uses the defaults. */
  declaration?: boolean | XMLDeclaration | undefined;
}

/** Thrown when the input cannot be represented as well-formed XML 1.0. */
export class XMLRenderError extends Error {
  override readonly name = "XMLRenderError";
  /** Element names from the root to the failing element. */
  readonly path: readonly string[];

  constructor(message: string, path: readonly string[]) {
    super(path.length > 0 ? `${message} (at ${path.join("/")})` : message);
    this.path = [...path];
  }
}

const TEXT_ESCAPES = new Map<string, string>([
  ["&", "&amp;"],
  ['"', "&quot;"],
  ["'", "&apos;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ["\r", "&#13;"],
]);

/** Attribute values also need tab and newline kept, or the parser turns them into spaces. */
const ATTRIBUTE_ESCAPES = new Map<string, string>([
  ...TEXT_ESCAPES,
  ["\t", "&#9;"],
  ["\n", "&#10;"],
]);

const TEXT_PATTERN = /[&"'<>\r]/g;
const ATTRIBUTE_PATTERN = /[&"'<>\r\t\n]/g;

// Production [4] and [4a] of XML 1.0 (fifth edition).
const NAME_START =
  ":A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF" +
  "\\u200C-\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD" +
  "\\u{10000}-\\u{EFFFF}";
const NAME_EXTRA = "\\-.0-9\\u00B7\\u0300-\\u036F\\u203F-\\u2040";
const XML_NAME = new RegExp(`^[${NAME_START}][${NAME_START}${NAME_EXTRA}]*$`, "u");

// Characters outside the `Char` production of XML 1.0, plus unpaired surrogates.
// oxlint-disable-next-line eslint/no-control-regex
const INVALID_XML_CHAR =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const MAX_INDENT = 16;

/**
 * Escapes `& " ' < >` and carriage returns for use in element text.
 *
 * This does not remove characters that XML 1.0 cannot represent;
 * {@link renderXML} rejects those instead.
 */
export function escapeXML(value: string): string {
  return value.replace(TEXT_PATTERN, (char) => TEXT_ESCAPES.get(char) ?? char);
}

function escapeAttribute(value: string): string {
  return value.replace(ATTRIBUTE_PATTERN, (char) => ATTRIBUTE_ESCAPES.get(char) ?? char);
}

/**
 * Serializes a value to an XML string.
 *
 * The output is a fragment unless the input has exactly one root element;
 * no check is made for that. `undefined` and empty arrays render nothing.
 *
 * @throws {@link XMLRenderError} for invalid names, duplicate attributes,
 * characters XML 1.0 cannot represent, non-finite numbers, unsupported
 * values (functions, symbols, bigint, `Date`, `Map`, class instances) and
 * circular references.
 * @throws `TypeError` or `RangeError` for invalid options.
 */
export function renderXML(node?: XMLNode, options: RenderXMLOptions = {}): string {
  const indent = resolveIndent(options.indent);
  const ctx: Context = { out: [], indent, ancestors: new Set(), path: [] };
  if (options.declaration) {
    ctx.out.push(renderDeclaration(options.declaration));
  }
  writeNode(ctx, node, 0);
  return ctx.out.join(indent ? "\n" : "");
}

export { renderXML as xml };

interface Context {
  /** One entry per output line. */
  readonly out: string[];
  readonly indent: string;
  /** Objects and arrays currently being written, for cycle detection. */
  readonly ancestors: Set<object>;
  /** Element names from the root to the current element. */
  readonly path: string[];
}

function fail(message: string, path: readonly string[]): never {
  throw new XMLRenderError(message, path);
}

function resolveIndent(indent: RenderXMLOptions["indent"]): string {
  if (indent === undefined || indent === false) return "";
  if (indent === true) return "  ";
  if (typeof indent === "number") {
    if (!Number.isInteger(indent) || indent < 0 || indent > MAX_INDENT) {
      throw new RangeError(`indent must be an integer from 0 to ${MAX_INDENT}, got ${indent}`);
    }
    return " ".repeat(indent);
  }
  if (typeof indent === "string") {
    if (!/^[ \t]*$/.test(indent)) {
      throw new TypeError("indent must consist of spaces and tabs only");
    }
    return indent;
  }
  throw new TypeError("indent must be a boolean, a number or a string");
}

function renderDeclaration(declaration: true | XMLDeclaration): string {
  const decl: XMLDeclaration = declaration === true ? {} : declaration;
  const { version = "1.0", encoding = "UTF-8", standalone } = decl;
  if (!/^1\.\d+$/.test(version)) {
    throw new TypeError(`Invalid XML version: ${JSON.stringify(version)}`);
  }
  if (!/^[A-Za-z][\w.-]*$/.test(encoding)) {
    throw new TypeError(`Invalid XML encoding name: ${JSON.stringify(encoding)}`);
  }
  let standaloneAttribute = "";
  if (standalone !== undefined) {
    const value = standalone === true ? "yes" : standalone === false ? "no" : standalone;
    if (value !== "yes" && value !== "no") {
      throw new TypeError(`standalone must be true, false, "yes" or "no"`);
    }
    standaloneAttribute = ` standalone="${value}"`;
  }
  return `<?xml version="${version}" encoding="${encoding}"${standaloneAttribute}?>`;
}

function isNodeArray(node: XMLNode): node is readonly XMLNode[] {
  return Array.isArray(node);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isReservedKey(key: string): boolean {
  return key === "$attr" || key === "$text" || key === "$cdata" || key.startsWith("@");
}

function enter(ctx: Context, value: object): void {
  if (ctx.ancestors.has(value)) {
    fail("circular reference", ctx.path);
  }
  ctx.ancestors.add(value);
}

function enterObject(ctx: Context, value: object): void {
  if (!isPlainObject(value)) {
    fail("only plain objects, arrays and primitives can be rendered", ctx.path);
  }
  enter(ctx, value);
}

function assertName(ctx: Context, name: string, kind: "element" | "attribute"): void {
  if (XML_NAME.test(name)) return;
  const hint =
    name.startsWith("$") || name.startsWith("@")
      ? "; keys starting with $ or @ are reserved for attributes and text inside an element"
      : "";
  fail(`invalid ${kind} name ${JSON.stringify(name)}${hint}`, ctx.path);
}

/** Converts a scalar to a string and rejects values XML cannot carry. */
function scalarToString(ctx: Context, value: unknown): string {
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      fail(`cannot render the non-finite number ${String(value)}`, ctx.path);
    }
    text = String(value);
  } else if (typeof value === "boolean") {
    text = String(value);
  } else {
    return fail(`unsupported value of type ${typeof value}`, ctx.path);
  }
  const invalid = INVALID_XML_CHAR.exec(text);
  if (invalid) {
    const code = text.charCodeAt(invalid.index).toString(16).toUpperCase().padStart(4, "0");
    fail(`value contains U+${code}, which XML 1.0 cannot represent`, ctx.path);
  }
  return text;
}

/** Writes a node that is not bound to an element name (the root, or an item of a root array). */
function writeNode(ctx: Context, node: XMLNode, depth: number): void {
  if (node === undefined || node === null) return;
  if (isNodeArray(node)) {
    enter(ctx, node);
    for (const item of node) {
      writeNode(ctx, item, depth);
    }
    ctx.ancestors.delete(node);
    return;
  }
  if (typeof node === "object") {
    enterObject(ctx, node);
    for (const [tag, value] of Object.entries(node)) {
      writeElement(ctx, tag, value, depth);
    }
    ctx.ancestors.delete(node);
    return;
  }
  const text = escapeXML(scalarToString(ctx, node));
  if (text !== "") {
    ctx.out.push(ctx.indent.repeat(depth) + text);
  }
}

function writeElement(ctx: Context, name: string, value: XMLNode, depth: number): void {
  if (value === undefined) return;
  if (isNodeArray(value)) {
    enter(ctx, value);
    for (const item of value) {
      writeElement(ctx, name, item, depth);
    }
    ctx.ancestors.delete(value);
    return;
  }
  assertName(ctx, name, "element");
  ctx.path.push(name);
  writeElementBody(ctx, name, value, depth);
  ctx.path.pop();
}

function writeElementBody(
  ctx: Context,
  name: string,
  value: XMLObject | string | number | boolean | null,
  depth: number,
): void {
  const pad = ctx.indent.repeat(depth);
  if (value === null) {
    ctx.out.push(`${pad}<${name}/>`);
    return;
  }
  if (typeof value !== "object") {
    ctx.out.push(`${pad}<${name}>${escapeXML(scalarToString(ctx, value))}</${name}>`);
    return;
  }

  enterObject(ctx, value);

  // Pass 1: attributes and inline content, in key order.
  const attributes = new Map<string, string>();
  const addAttribute = (attributeName: string, attributeValue: unknown): void => {
    assertName(ctx, attributeName, "attribute");
    if (attributeValue === undefined || attributeValue === null) return;
    if (attributes.has(attributeName)) {
      fail(`duplicate attribute "${attributeName}"`, ctx.path);
    }
    attributes.set(attributeName, escapeAttribute(scalarToString(ctx, attributeValue)));
  };

  const inline: string[] = [];
  let hasInline = false;
  const entries = Object.entries(value);
  for (const [key, entry] of entries) {
    if (key === "$attr") {
      if (entry === undefined || entry === null) continue;
      if (!isPlainObject(entry)) {
        fail("$attr must be a plain object", ctx.path);
      }
      for (const [attributeName, attributeValue] of Object.entries(entry)) {
        addAttribute(attributeName, attributeValue);
      }
    } else if (key.startsWith("@")) {
      addAttribute(key.slice(1), entry);
    } else if (key === "$text") {
      if (entry !== undefined && entry !== null) {
        hasInline = true;
        inline.push(escapeXML(scalarToString(ctx, entry)));
      }
    } else if (key === "$cdata") {
      if (entry !== undefined && entry !== null) {
        hasInline = true;
        const cdata = scalarToString(ctx, entry).replaceAll("]]>", "]]]]><![CDATA[>");
        inline.push(`<![CDATA[${cdata}]]>`);
      }
    }
  }

  const attributeString = [...attributes].map(([n, v]) => ` ${n}="${v}"`).join("");
  const text = inline.join("");

  // Pass 2: children. The opening tag is a placeholder until we know
  // whether anything was written between the tags.
  const openIndex = ctx.out.length;
  ctx.out.push("");
  if (text !== "") {
    ctx.out.push(ctx.indent.repeat(depth + 1) + text);
  }
  const childrenStart = ctx.out.length;
  for (const [key, entry] of entries) {
    if (!isReservedKey(key)) {
      writeElement(ctx, key, entry, depth + 1);
    }
  }

  if (ctx.out.length === childrenStart) {
    ctx.out.length = openIndex;
    ctx.out.push(
      hasInline
        ? `${pad}<${name}${attributeString}>${text}</${name}>`
        : `${pad}<${name}${attributeString}/>`,
    );
  } else {
    ctx.out[openIndex] = `${pad}<${name}${attributeString}>`;
    ctx.out.push(`${pad}</${name}>`);
  }
  ctx.ancestors.delete(value);
}
