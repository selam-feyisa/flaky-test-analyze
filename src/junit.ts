import type { TestRun } from "./types";

interface XmlNode {
  name: string;
  attributes: Record<string, string>;
  children: Array<XmlNode | string>;
}

export function parseJUnitXml(input: string): TestRun[] {
  const root = parseXml(input.replace(/^\uFEFF/, ""));
  const rootName = localName(root.name);
  if (rootName !== "testsuite" && rootName !== "testsuites") {
    throw new Error("The XML root must be a JUnit <testsuite> or <testsuites> element.");
  }

  const runs: TestRun[] = [];
  const visit = (node: XmlNode, inheritedTimestamp?: string) => {
    const name = localName(node.name);
    const suiteTimestamp = name === "testsuite" ? node.attributes.timestamp || inheritedTimestamp : inheritedTimestamp;
    if (name === "testcase") {
      const caseName = node.attributes.name?.trim() ?? "";
      const className = node.attributes.classname?.trim() ?? "";
      const testName = className && caseName ? `${className}.${caseName}` : className || caseName;
      if (!testName) throw new Error("JUnit XML contains a <testcase> without a name or classname.");
      const failure = node.children.find(
        (child): child is XmlNode => typeof child !== "string" && ["failure", "error"].includes(localName(child.name)),
      );
      const message = failure
        ? (failure.attributes.message || textContent(failure)).trim()
        : "";
      const timestamp = node.attributes.timestamp || suiteTimestamp;
      runs.push({
        id: `junit-${runs.length + 1}`,
        testName,
        status: failure ? "failed" : "passed",
        ...(failure && message ? { failureMessage: message } : {}),
        ...(timestamp ? { timestamp } : {}),
      });
      return;
    }
    for (const child of node.children) {
      if (typeof child !== "string") visit(child, suiteTimestamp);
    }
  };
  visit(root);
  if (!runs.length) throw new Error("No <testcase> entries were found in the JUnit XML file.");
  return runs;
}

function parseXml(input: string): XmlNode {
  let index = 0;
  let root: XmlNode | undefined;
  const stack: XmlNode[] = [];
  const fail = (): never => { throw new Error("Malformed XML: check the JUnit XML syntax and matching tags."); };
  const appendText = (text: string) => {
    if (!stack.length) {
      if (text.trim()) fail();
      return;
    }
    if (text) stack[stack.length - 1].children.push(decodeEntities(text));
  };
  while (index < input.length) {
    if (input[index] !== "<") {
      const next = input.indexOf("<", index);
      const end = next < 0 ? input.length : next;
      appendText(input.slice(index, end));
      index = end;
      continue;
    }
    if (input.startsWith("<!--", index)) {
      const end = input.indexOf("-->", index + 4);
      if (end < 0) fail();
      index = end + 3;
      continue;
    }
    if (input.startsWith("<?", index)) {
      const end = input.indexOf("?>", index + 2);
      if (end < 0) fail();
      index = end + 2;
      continue;
    }
    if (input.startsWith("<![CDATA[", index)) {
      const end = input.indexOf("]]>", index + 9);
      if (end < 0 || !stack.length) fail();
      stack[stack.length - 1].children.push(input.slice(index + 9, end));
      index = end + 3;
      continue;
    }
    if (/^<!DOCTYPE\b/i.test(input.slice(index))) {
      let cursor = index + 9;
      let quote = "";
      let bracketDepth = 0;
      for (; cursor < input.length; cursor += 1) {
        const char = input[cursor];
        if (quote) { if (char === quote) quote = ""; }
        else if (char === "'" || char === '"') quote = char;
        else if (char === "[") bracketDepth += 1;
        else if (char === "]") bracketDepth -= 1;
        else if (char === ">" && bracketDepth === 0) break;
      }
      if (cursor >= input.length) fail();
      index = cursor + 1;
      continue;
    }
    if (input.startsWith("<!", index)) fail();

    const end = findTagEnd(input, index + 1);
    if (end < 0) fail();
    const raw = input.slice(index + 1, end);
    index = end + 1;
    if (raw.startsWith("/")) {
      const closingName = raw.slice(1).trim();
      const current = stack.pop();
      if (!current || current.name !== closingName || !/^[:\w.-]+$/.test(closingName)) fail();
      continue;
    }
    const selfClosing = /\/\s*$/.test(raw);
    const content = selfClosing ? raw.replace(/\/\s*$/, "") : raw;
    const tag = parseStartTag(content);
    const node: XmlNode = { ...tag, children: [] };
    if (stack.length) stack[stack.length - 1].children.push(node);
    else if (root) fail();
    else root = node;
    if (!selfClosing) stack.push(node);
  }
  if (stack.length) fail();
  if (!root) throw new Error("Malformed XML: check the JUnit XML syntax and matching tags.");
  return root;
}

function parseStartTag(raw: string): Pick<XmlNode, "name" | "attributes"> {
  let index = 0;
  const skipSpace = () => { while (/\s/.test(raw[index] ?? "")) index += 1; };
  skipSpace();
  const nameMatch = raw.slice(index).match(/^[:\w.-]+/);
  if (!nameMatch) throw new Error("Malformed XML: invalid element name.");
  const name = nameMatch[0];
  index += name.length;
  const attributes: Record<string, string> = {};
  while (index < raw.length) {
    skipSpace();
    if (index >= raw.length) break;
    const attributeMatch = raw.slice(index).match(/^[:\w.-]+/);
    if (!attributeMatch) throw new Error("Malformed XML: invalid attribute.");
    const attributeName = attributeMatch[0];
    if (attributeName in attributes) throw new Error("Malformed XML: duplicate attribute.");
    index += attributeName.length;
    skipSpace();
    if (raw[index] !== "=") throw new Error("Malformed XML: attribute value is missing.");
    index += 1;
    skipSpace();
    const quote = raw[index];
    if (quote !== "'" && quote !== '"') throw new Error("Malformed XML: attribute value must be quoted.");
    const end = raw.indexOf(quote, index + 1);
    if (end < 0) throw new Error("Malformed XML: unclosed attribute value.");
    attributes[attributeName] = decodeEntities(raw.slice(index + 1, end));
    index = end + 1;
  }
  return { name, attributes };
}

function findTagEnd(input: string, start: number) {
  let quote = "";
  for (let index = start; index < input.length; index += 1) {
    const char = input[index];
    if (quote) { if (char === quote) quote = ""; }
    else if (char === "'" || char === '"') quote = char;
    else if (char === ">") return index;
  }
  return -1;
}

function decodeEntities(value: string) {
  const withoutEntities = value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, "");
  if (withoutEntities.includes("&")) throw new Error("Malformed XML: unknown or incomplete entity.");
  const decoded = value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_entity, code: string) => {
    if (code[0] !== "#") return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[code.toLowerCase()];
    const numeric = code[1].toLowerCase() === "x" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
    if (!Number.isFinite(numeric) || numeric <= 0 || numeric > 0x10ffff || (numeric >= 0xd800 && numeric <= 0xdfff)) {
      throw new Error("Malformed XML: invalid character entity.");
    }
    return String.fromCodePoint(numeric);
  });
  return decoded;
}

function textContent(node: XmlNode): string {
  return node.children.map((child) => typeof child === "string" ? child : textContent(child)).join("");
}

function localName(name: string) {
  return name.split(":").pop() ?? name;
}
