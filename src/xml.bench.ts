import { isDeepStrictEqual } from "node:util";
import { XMLBuilder, XMLParser } from "fast-xml-parser";
import { toXML } from "jstoxml";
import { barplot, bench, do_not_optimize, run, summary } from "mitata";
import nodeXml from "xml";
import { create } from "xmlbuilder2";
import xml2js from "xml2js";
import { renderXML } from "../src/xml.ts";

const FEED_TITLE = "Benchmark & Feed";
const FEED_LINK = "https://example.com";
const DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>';
const SIZES = [10, 1000, 10_000] as const;

interface Item {
  readonly id: number;
  readonly title: string;
  readonly link: string;
  readonly body: string;
}

interface Workload {
  readonly name: string;
  readonly title: (i: number) => string;
  readonly body: (i: number) => string;
  /** Wrap the description in CDATA for libraries that support it. */
  readonly cdata: boolean;
}

const WORKLOADS: readonly Workload[] = [
  {
    name: "escaped",
    title: (i) => `Post #${i} <"quoted" & 'escaped'>`,
    body: (i) => `<p>Body ${i}</p>`,
    cdata: true,
  },
  {
    name: "plain",
    title: (i) => `Post number ${i}`,
    body: (i) => `Body of post number ${i}`,
    cdata: false,
  },
];

function makeItems(workload: Workload, size: number): Item[] {
  return Array.from({ length: size }, (_, id) => ({
    id,
    title: workload.title(id),
    link: `https://example.com/posts/${id}`,
    body: workload.body(id),
  }));
}

/** Input shared by libraries that use the `@attr` and `$cdata` convention. */
function feedInput(items: readonly Item[], cdata: boolean) {
  return {
    rss: {
      "@version": "2.0",
      channel: {
        title: FEED_TITLE,
        link: FEED_LINK,
        item: items.map((it) => ({
          "@id": it.id,
          title: it.title,
          link: it.link,
          description: cdata ? { $cdata: it.body } : it.body,
        })),
      },
    },
  };
}

interface Contender {
  readonly name: string;
  /** Builds the library's native input once. The returned function is the timed one. */
  readonly prepare: (items: readonly Item[], cdata: boolean) => () => string;
}

const fxpBuilder = new XMLBuilder({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  cdataPropName: "$cdata",
  suppressEmptyNode: true,
});
const xml2jsBuilder = new xml2js.Builder({ headless: false, renderOpts: { pretty: false } });

const REFERENCE_NAME = "renderXML (local)";

const contenders: readonly Contender[] = [
  {
    name: REFERENCE_NAME,
    prepare: (items, cdata) => {
      const input = feedInput(items, cdata);
      return () => renderXML(input, { declaration: true });
    },
  },
  {
    name: "fast-xml-parser",
    prepare: (items, cdata) => {
      const input = feedInput(items, cdata);
      return () => DECLARATION + fxpBuilder.build(input);
    },
  },
  {
    name: "jstoxml",
    prepare: (items, cdata) => {
      const input = {
        _name: "rss",
        _attrs: { version: "2.0" },
        _content: {
          channel: [
            { title: FEED_TITLE },
            { link: FEED_LINK },
            ...items.map((it) => ({
              _name: "item",
              _attrs: { id: it.id },
              _content: {
                title: it.title,
                link: it.link,
                description: cdata ? `<![CDATA[${it.body}]]>` : it.body,
              },
            })),
          ],
        },
      };
      return () => toXML(input, { header: true });
    },
  },
  {
    name: "xml (dylang/node-xml)",
    prepare: (items, cdata) => {
      const input = [
        {
          rss: [
            { _attr: { version: "2.0" } },
            {
              channel: [
                { title: FEED_TITLE },
                { link: FEED_LINK },
                ...items.map((it) => ({
                  item: [
                    { _attr: { id: it.id } },
                    { title: it.title },
                    { link: it.link },
                    { description: cdata ? { _cdata: it.body } : it.body },
                  ],
                })),
              ],
            },
          ],
        },
      ];
      return () => nodeXml(input, { declaration: true });
    },
  },
  {
    name: "xmlbuilder2",
    prepare: (items, cdata) => {
      const input = feedInput(items, cdata);
      return () => create(input).end({ headless: false });
    },
  },
  {
    // No CDATA support: the description is always escaped text.
    name: "xml2js",
    prepare: (items) => {
      const input = {
        rss: {
          $: { version: "2.0" },
          channel: {
            title: FEED_TITLE,
            link: FEED_LINK,
            item: items.map((it) => ({
              $: { id: it.id },
              title: it.title,
              link: it.link,
              description: it.body,
            })),
          },
        },
      };
      return () => xml2jsBuilder.buildObject(input);
    },
  },
];

// The document every library must produce, as seen by one reference parser.
// It is built from the data, not from any contender's output.
function expectedTree(items: readonly Item[]): unknown {
  return {
    rss: {
      "@version": "2.0",
      channel: {
        title: FEED_TITLE,
        link: FEED_LINK,
        item: items.map((it) => ({
          "@id": String(it.id),
          title: it.title,
          link: it.link,
          description: it.body,
        })),
      },
    },
  };
}

const referenceParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  ignoreDeclaration: true,
  parseTagValue: false,
  parseAttributeValue: false,
});

const reverse = process.argv.includes("--reverse");
const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice("--only=".length);

let active = contenders.filter(
  (contender) => only === undefined || new RegExp(only, "i").test(contender.name),
);
if (reverse) active = active.toReversed();
if (active.length === 0) {
  throw new Error(`--only=${only} matches no contender`);
}

interface Prepared {
  readonly name: string;
  readonly render: () => string;
  readonly output: string;
}
const everything: Prepared[] = [];

for (const workload of WORKLOADS) {
  for (const size of SIZES) {
    const items = makeItems(workload, size);
    const label = `${workload.name}, ${size} items`;

    // Only used to report whether other libraries write the same bytes.
    const reference = renderXML(feedInput(items, workload.cdata), { declaration: true });
    const expected = expectedTree(items);
    console.log(`\n[${label}]`);

    const prepared = active.map((contender): Prepared => {
      const render = contender.prepare(items, workload.cdata);
      const output = render();
      if (!isDeepStrictEqual(referenceParser.parse(output) as unknown, expected)) {
        throw new Error(
          `${contender.name}: parsed output differs from the expected document (${label})`,
        );
      }
      const identical =
        contender.name === REFERENCE_NAME
          ? ""
          : output === reference
            ? "identical to renderXML"
            : "differs in bytes";
      console.log(
        `  ${contender.name.padEnd(24)} ${String(output.length).padStart(8)} bytes  ${identical}`,
      );
      return { name: contender.name, render, output };
    });
    everything.push(...prepared);

    barplot(() => {
      summary(() => {
        for (const { name, render } of prepared) {
          bench(`${name} | ${workload.name} | ${size}`, () => do_not_optimize(render()));
        }
      });
    });
  }
}

console.log(`\norder: ${active.map((contender) => contender.name).join(" > ")}\n`);
await run();

// A benchmark that changes its own input or leaks state measured the wrong thing.
for (const { name, render, output } of everything) {
  if (render() !== output) {
    throw new Error(`${name}: output changed after the benchmark (input mutated or state leaked)`);
  }
}
console.log("post-run check: all outputs unchanged");
