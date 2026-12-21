// A name declared with const or let can't be read before its line runs. TypeScript only catches that when the read is
// written directly in the code before it: inside a callback it assumes the callback runs later. map(), filter() and the
// like run theirs at once, so `const a = xs.map(() => b); const b = ...` compiles and then throws on every render.
// In a component that is a blank screen: React drops the whole page. This walks the app's code for that pattern.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { parseSync } from "rolldown/utils";

type Node = { type: string; start: number; [k: string]: unknown };
const EAGER = new Set(["map", "flatMap", "filter", "forEach", "some", "every", "find", "findIndex", "findLast", "reduce", "sort", "toSorted"]);
const FN = new Set(["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"]);
const TS_EXPR = new Set(["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSInstantiationExpression", "TSTypeAssertion"]);
const TYPE_KEYS = new Set(["typeAnnotation", "returnType", "typeParameters", "typeArguments", "superTypeArguments"]);
const isNode = (x: unknown): x is Node => !!x && typeof x === "object" && typeof (x as Node).type === "string";

/** Every name a pattern (a declaration's left side, a parameter) binds. */
function bound(p: unknown, out: Set<string> = new Set()): Set<string> {
  if (!isNode(p)) return out;
  if (p.type === "Identifier") out.add(p.name as string);
  else if (p.type === "ObjectPattern") for (const q of p.properties as Node[]) bound(q.type === "RestElement" ? q.argument : q.value, out);
  else if (p.type === "ArrayPattern") for (const q of p.elements as Node[]) bound(q, out);
  else if (p.type === "RestElement") bound(p.argument, out);
  else if (p.type === "AssignmentPattern") bound(p.left, out);
  return out;
}

/** Names declared anywhere inside a function (its parameters and its own declarations): they hide the outer ones. */
function declaredIn(fn: Node): Set<string> {
  const out = new Set<string>();
  for (const p of fn.params as Node[]) bound(p, out);
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isNode(n)) return;
    if (n.type === "VariableDeclarator") bound(n.id, out);
    for (const [k, v] of Object.entries(n)) if (k !== "type" && typeof v === "object") walk(v);
  };
  walk(fn.body);
  return out;
}

export function earlyReads(code: string, file = "x.tsx"): string[] {
  const { program, errors } = parseSync(file, code);
  assert.equal(errors.length, 0, file + ": " + errors.map((e) => e.message).join("; "));
  const found: string[] = [];
  const line = (at: number) => code.slice(0, at).split("\n").length;
  const block = (stmts: Node[]) => {
    const later = new Map<string, number>(); // name → the statement that declares it
    stmts.forEach((s, i) => { if (s.type === "VariableDeclaration" && s.kind !== "var") for (const d of s.declarations as Node[]) for (const x of bound(d.id)) later.set(x, i); });
    stmts.forEach((s, i) => {
      // eager: this code runs as the statement does; hidden: names an inner function declares itself
      const walk = (n: unknown, eager: boolean, hidden: Set<string>, parent?: Node, key?: string) => {
        if (Array.isArray(n)) return n.forEach((x) => walk(x, eager, hidden, parent, key));
        if (!isNode(n)) return;
        if (n.type.startsWith("TS") && !TS_EXPR.has(n.type) || n.type === "ImportDeclaration" || n.type === "ExportSpecifier") return; // not run
        if (FN.has(n.type)) {
          const callee = parent?.type === "CallExpression" && key === "arguments" ? parent.callee as Node : undefined;
          const now = eager && callee?.type === "StaticMemberExpression" || eager && callee?.type === "MemberExpression" && !callee.computed;
          eager = !!now && EAGER.has(((callee!.property as Node).name as string));
          hidden = new Set([...hidden, ...declaredIn(n)]);
        }
        if (n.type === "Identifier" && eager && !hidden.has(n.name as string)) {
          const at = later.get(n.name as string);
          const ref = !(parent?.type?.endsWith("MemberExpression") && key === "property" && !parent.computed)
            && !(parent?.type === "Property" && key === "key" && !parent.computed) && parent?.type !== "VariableDeclarator";
          if (at !== undefined && at > i && ref) found.push(`${file}:${line(n.start)} reads ${n.name} before its line ${line(stmts[at].start)}`);
        }
        if (n.type === "BlockStatement" || n.type === "Program") { block(n.body as Node[]); if (n !== s) return; }
        for (const [k, v] of Object.entries(n)) if (k !== "type" && !TYPE_KEYS.has(k) && typeof v === "object") walk(v, eager, hidden, n, k);
      };
      walk(s, true, new Set());
    });
  };
  block(program.body as unknown as Node[]);
  return [...new Set(found)];
}

test("early reads: a map() callback reading a const declared after it is caught", () => {
  const bad = "export function F(xs: number[]) {\n  const a = xs.map((x) => live ? x : 0);\n  const live = xs.length > 0;\n  return a;\n}";
  assert.deepEqual(earlyReads(bad), ["x.tsx:2 reads live before its line 3"]);
  assert.equal(earlyReads(bad.replace("const live", "const later")).length, 0); // not the same name
  assert.equal(earlyReads("function F() {\n  const f = () => b;\n  const b = 1;\n  return f;\n}").length, 0); // called later: fine
  assert.equal(earlyReads("function F(xs: number[]) {\n  const a = xs.map((b) => b);\n  const b = 1;\n  return a;\n}").length, 0); // its own b
  assert.equal(earlyReads("function F(xs: number[]) {\n  const a = xs.map((x) => <i k={x} on={live} />);\n  const live = 1;\n}").length, 1); // in JSX too
});

test("early reads: none in the app's code (a message's reactions read `live` early: every chat opened to a blank screen)", () => {
  const dir = new URL("./", import.meta.url), files: string[] = [];
  const list = (d: URL) => { for (const e of readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) list(new URL(e.name + "/", d));
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts")) files.push(new URL(e.name, d).pathname);
  } };
  list(dir);
  assert.ok(files.some((f) => f.endsWith("ui/Message.tsx")));
  assert.deepEqual(files.flatMap((f) => earlyReads(readFileSync(f, "utf8"), f.slice(dir.pathname.length))), []);
});
