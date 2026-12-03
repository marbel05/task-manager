/* global process, console, setTimeout, clearTimeout */
// Lightweight mutation testing runner (fallback when Stryker cannot be installed).
//
// It is NOT Stryker. It applies a Stryker-like set of mutation operators to the files below using an
// acorn AST, runs the unit tests (`tests/unit`) for every mutant in an isolated copy of the project and
// classifies it as Killed / Survived / Timeout / CompileError. Output: reports/mutation/mutation-lite.json
//
// Usage: node scripts/mutation-lite.mjs [--workers=2] [--timeout=60000] [--only=path/substring]
import { parse } from 'acorn';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split('=')[1] : def;
};
const WORKERS = Number(arg('workers', 2));
const TIMEOUT = Number(arg('timeout', 20000));
const ONLY = arg('only', '');
const TARGETS = [
  'src/validation/task.validation.js',
  'src/services/task.service.js',
  'src/repositories/task.repository.js',
].filter((f) => f.includes(ONLY));

const SWAPS = {
  '===': '!==',
  '!==': '===',
  '==': '!=',
  '!=': '==',
  '<': '>=',
  '<=': '>',
  '>': '<=',
  '>=': '<',
  '+': '-',
  '-': '+',
  '*': '/',
  '/': '*',
  '%': '*',
};
const BOUNDARY = { '<': '<=', '<=': '<', '>': '>=', '>=': '>' };

function collect(file) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
  const out = [];
  const add = (node, operator, replacement) =>
    out.push({
      file,
      operator,
      start: node.start,
      end: node.end,
      line: node.loc.start.line,
      original: source.slice(node.start, node.end),
      replacement,
    });
  const walk = (node, parent) => {
    if (!node || typeof node.type !== 'string') return;
    const text = (n) => source.slice(n.start, n.end);
    switch (node.type) {
      case 'BinaryExpression': {
        const left = text(node.left);
        const right = text(node.right);
        if (SWAPS[node.operator])
          add(
            node,
            `Arithmetic/Equality ${node.operator}`,
            `${left} ${SWAPS[node.operator]} ${right}`,
          );
        if (BOUNDARY[node.operator])
          add(node, `Boundary ${node.operator}`, `${left} ${BOUNDARY[node.operator]} ${right}`);
        break;
      }
      case 'LogicalExpression': {
        const left = text(node.left);
        const right = text(node.right);
        const alt = node.operator === '&&' ? '||' : node.operator === '||' ? '&&' : '&&';
        add(node, `Logical ${node.operator}`, `${left} ${alt} ${right}`);
        if (node.operator !== '??') {
          add(node, 'Logical operand left', `(${left})`);
          add(node, 'Logical operand right', `(${right})`);
        }
        break;
      }
      case 'UnaryExpression':
        if (node.operator === '!') add(node, 'Remove !', text(node.argument));
        break;
      case 'Literal':
        if (typeof node.value === 'boolean' && parent?.type !== 'Property')
          add(node, 'Boolean literal', String(!node.value));
        else if (
          typeof node.value === 'string' &&
          node.value !== '' &&
          !['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(
            parent?.type,
          ) &&
          !(parent?.type === 'Property' && parent.key === node) &&
          !(parent?.type === 'ExpressionStatement')
        )
          add(node, 'String literal', '""');
        break;
      case 'TemplateLiteral':
        if (node.quasis.length > 1 || node.quasis[0].value.raw !== '')
          add(node, 'Template literal', '``');
        break;
      case 'IfStatement':
      case 'ConditionalExpression':
      case 'WhileStatement':
        add(node.test, `Condition true (${node.type})`, 'true');
        add(node.test, `Condition false (${node.type})`, 'false');
        break;
      case 'BlockStatement':
        if (node.body.length > 0 && !(parent?.type === 'Program')) add(node, 'Empty block', '{}');
        break;
      case 'ArrayExpression':
        if (node.elements.length > 0) add(node, 'Empty array', '[]');
        break;
      case 'ObjectExpression':
        if (node.properties.length > 0) add(node, 'Empty object', '{}');
        break;
      case 'ArrowFunctionExpression':
        if (node.body.type !== 'BlockStatement') add(node.body, 'Arrow body', 'undefined');
        break;
      case 'MemberExpression':
      case 'CallExpression':
        if (node.optional) {
          const t = text(node);
          // a?.b -> a.b ; a?.() -> a()
          const idx =
            node.type === 'MemberExpression'
              ? source.indexOf('?.', node.object.end)
              : source.indexOf('?.', node.callee.end);
          if (idx >= node.start && idx < node.end) {
            add(
              node,
              'Optional chaining',
              t.slice(0, idx - node.start) +
                (node.computed && node.type === 'MemberExpression'
                  ? ''
                  : node.type === 'MemberExpression'
                    ? '.'
                    : '') +
                t.slice(idx - node.start + 2),
            );
          }
        }
        break;
      case 'UpdateExpression':
        add(
          node,
          `Update ${node.operator}`,
          `${node.prefix ? (node.operator === '++' ? '--' : '++') : ''}${text(node.argument)}${node.prefix ? '' : node.operator === '++' ? '--' : '++'}`,
        );
        break;
      case 'ReturnStatement':
        if (node.argument) add(node.argument, 'Return value', 'undefined');
        break;
      default:
    }
    for (const key of Object.keys(node)) {
      const child = node[key];
      if (Array.isArray(child))
        child.forEach((c) => c && typeof c.type === 'string' && walk(c, node));
      else if (child && typeof child.type === 'string') walk(child, node);
    }
  };
  walk(ast, null);
  const seen = new Set();
  return out.filter((m) => {
    const k = `${m.start}:${m.end}:${m.replacement}`;
    if (seen.has(k) || m.replacement === m.original) return false;
    seen.add(k);
    return true;
  });
}

function copyProject(dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of ['src', 'tests', 'scripts', 'package.json']) {
    fs.cpSync(path.join(root, entry), path.join(dest, entry), { recursive: true });
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dest, 'node_modules'), 'dir');
}

function runTests(cwd) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['scripts/run-jest.js', 'tests/unit', '--bail', '--silent'],
      {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: true,
      },
    );
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, 'SIGKILL'); // kill the whole process group (jest runs as a grandchild)
      } catch {
        child.kill('SIGKILL');
      }
    }, TIMEOUT);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut || signal === 'SIGKILL') return resolve('Timeout');
      if (code === 0) return resolve('Survived');
      if (/SyntaxError|Cannot find module|Unexpected token/.test(output) && !/Tests:/.test(output))
        return resolve('CompileError');
      resolve('Killed');
    });
  });
}

const mutants = TARGETS.flatMap(collect).map((m, i) => ({ id: i + 1, ...m }));
console.log(
  `Mutants: ${mutants.length} in ${TARGETS.length} files, workers: ${WORKERS}, cpus: ${os.cpus().length}`,
);

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mutation-lite-'));
const queue = [...mutants];
const sources = new Map(TARGETS.map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')]));
let done = 0;

async function worker(n) {
  const dir = path.join(base, `w${n}`);
  copyProject(dir);
  while (queue.length) {
    const m = queue.shift();
    const src = sources.get(m.file);
    const mutated = src.slice(0, m.start) + m.replacement + src.slice(m.end);
    const target = path.join(dir, m.file);
    fs.writeFileSync(target, mutated);
    m.status = await runTests(dir);
    fs.writeFileSync(target, src);
    done += 1;
    if (done % 25 === 0 || m.status === 'Survived') {
      process.stdout.write(
        `[${done}/${mutants.length}] ${m.status} ${m.file}:${m.line} ${m.operator}\n`,
      );
    }
  }
}

const started = Date.now();
await Promise.all(Array.from({ length: WORKERS }, (_, i) => worker(i)));
fs.rmSync(base, { recursive: true, force: true });

const summary = {};
for (const f of TARGETS) {
  const own = mutants.filter((m) => m.file === f);
  const count = (s) => own.filter((m) => m.status === s).length;
  const killed = count('Killed') + count('Timeout');
  const valid = own.length - count('CompileError');
  summary[f] = {
    total: own.length,
    killed: count('Killed'),
    timeout: count('Timeout'),
    survived: count('Survived'),
    compileError: count('CompileError'),
    score: valid ? Number(((killed / valid) * 100).toFixed(2)) : null,
  };
}
fs.mkdirSync(path.join(root, 'reports/mutation'), { recursive: true });
fs.writeFileSync(
  path.join(root, 'reports/mutation/mutation-lite.json'),
  JSON.stringify(
    {
      tool: 'mutation-lite (not Stryker)',
      seconds: Math.round((Date.now() - started) / 1000),
      summary,
      mutants,
    },
    null,
    2,
  ),
);
console.log(JSON.stringify(summary, null, 2));
console.log('Report: reports/mutation/mutation-lite.json');
