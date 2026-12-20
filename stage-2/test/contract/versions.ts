// The four version orders, written from the specification a second time and in another way than
// in the service: each version is taken apart on every comparison, nothing is kept.

export const ECOSYSTEMS = ['crane', 'heron', 'plain', 'wren'] as const;
export type Ecosystem = (typeof ECOSYSTEMS)[number];

const sign = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);
const text = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Negative when `a` is older than `b`, 0 when they are the same version. */
export function compare(ecosystem: Ecosystem, a: string, b: string): number {
  if (ecosystem === 'plain') return numbers(a.split('.'), b.split('.'));
  if (ecosystem === 'wren') return wren(a, b);
  if (ecosystem === 'heron') return heron(a, b);
  return crane(a, b);
}

function numbers(a: string[], b: string[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = sign(Number(a[i] ?? 0), Number(b[i] ?? 0));
    if (difference !== 0) return difference;
  }
  return 0;
}

function wren(a: string, b: string): number {
  const parts = (v: string): [string[], string[] | null] => {
    const [known] = v.split('+');
    const dash = known.indexOf('-');
    return dash < 0 ? [known.split('.'), null] : [known.slice(0, dash).split('.'), known.slice(dash + 1).split('.')];
  };
  const [[coreA, preA], [coreB, preB]] = [parts(a), parts(b)];
  const core = numbers(coreA, coreB);
  if (core !== 0) return core;
  if (preA === null || preB === null) return sign(preA === null ? 1 : 0, preB === null ? 1 : 0);
  for (let i = 0; i < Math.min(preA.length, preB.length); i++) {
    const [digitsA, digitsB] = [/^[0-9]+$/.test(preA[i]), /^[0-9]+$/.test(preB[i])];
    const difference = digitsA && digitsB ? sign(Number(preA[i]), Number(preB[i]))
      : digitsA ? 1 : digitsB ? -1 : text(preA[i], preB[i]);
    if (difference !== 0) return difference;
  }
  return sign(preA.length, preB.length);
}

function heron(a: string, b: string): number {
  const parts = (v: string) => {
    const [, epoch, release, kind, count] = /^(?:(\d+)!)?([\d.]*\d)(?:(a|b|rc|\.post|\.dev)(\d+))?$/.exec(v) as RegExpExecArray;
    return { epoch: Number(epoch ?? 0), release: release.split('.'), kind: ['.dev', 'a', 'b', 'rc', '', '.post'].indexOf(kind ?? ''), count: Number(count ?? 0) };
  };
  const [x, y] = [parts(a), parts(b)];
  return sign(x.epoch, y.epoch) || numbers(x.release, y.release) || sign(x.kind, y.kind) || sign(x.count, y.count);
}

function crane(a: string, b: string): number {
  const parts = (v: string): [number, string, string] => {
    const [epoch, rest] = v.includes(':') ? v.split(':') : ['0', v];
    const [upstream, revision] = rest.split('-');
    return [Number(epoch), upstream, revision ?? '0'];
  };
  const [x, y] = [parts(a), parts(b)];
  return sign(x[0], y[0]) || runs(x[1], y[1]) || runs(x[2], y[2]);
}

function runs(a: string, b: string): number {
  // "~", then the end of a run, then letters, then ".", then "+"
  const rank = (c: string | undefined): number =>
    (c === '~' ? 0 : c === undefined ? 1 : c === '.' ? 1000 : c === '+' ? 1001 : 100 + c.charCodeAt(0));
  while (a !== '' || b !== '') {
    const [otherA, otherB] = [a, b].map((v) => (/^[^0-9]*/.exec(v) as RegExpExecArray)[0]);
    for (let i = 0; i < Math.max(otherA.length, otherB.length); i++) {
      const difference = sign(rank(otherA[i]), rank(otherB[i]));
      if (difference !== 0) return difference;
    }
    [a, b] = [a.slice(otherA.length), b.slice(otherB.length)];
    const [digitsA, digitsB] = [a, b].map((v) => (/^[0-9]*/.exec(v) as RegExpExecArray)[0]);
    const difference = sign(Number(digitsA || 0), Number(digitsB || 0));
    if (difference !== 0) return difference;
    [a, b] = [a.slice(digitsA.length), b.slice(digitsB.length)];
  }
  return 0;
}

// ---- made-up versions ----------------------------------------------------------------------

type Below = (n: number) => number;

/** A version from a small space, so that near and equal ones are frequent. */
export function someVersion(ecosystem: Ecosystem, below: Below): string {
  const pick = (list: readonly string[]): string => list[below(list.length)];
  const n = (): string => pick(['0', '1', '2', '9', '10', '11']);
  if (ecosystem === 'plain') return [n(), n(), n()].join('.');
  if (ecosystem === 'wren') {
    const part = (): string => pick(['0', '1', '2', '10', 'a', 'b', 'rc', 'RC', 'alpha', 'a1', '1a', '-', '-1', 'a-b', 'Z']);
    const pre = below(3) === 0 ? '' : `-${Array.from({ length: 1 + below(3) }, part).join('.')}`;
    const build = below(4) === 0 ? `+${pick(['exp.7', '007', 'a-b', '0'])}` : '';
    return `${below(2)}.${below(2)}.${below(2)}${pre}${build}`;
  }
  if (ecosystem === 'heron') {
    const epoch = below(4) === 0 ? `${below(3)}!` : '';
    const release = Array.from({ length: 1 + below(5) }, () => pick(['0', '0', '1', '2', '10'])).join('.');
    return `${epoch}${release}${below(3) === 0 ? '' : pick(['a', 'b', 'rc', '.post', '.dev']) + pick(['0', '1', '2', '10'])}`;
  }
  const epoch = below(4) === 0 ? `${below(2)}:` : '';
  const tail = (): string => Array.from({ length: below(4) }, () => pick(['~', '~~', '.', '+', 'a', 'b', 'Z', 'rc', '0', '00', '1', '01', '2', '10'])).join('');
  const revision = below(2) === 0 ? '' : `-${pick(['0', '1', '00', '~', 'a', '.', '+1', '1a', '0~', '10'])}`;
  return `${epoch}${pick(['0', '1', '01', '2'])}${tail()}${revision}`;
}

/** Another way to write the same version, or the same text where there is none. */
export function rewritten(ecosystem: Ecosystem, v: string, below: Below): string {
  if (ecosystem === 'wren') return `${v.split('+')[0]}${below(3) === 0 ? '' : `+other.${below(9)}`}`;
  if (ecosystem === 'heron') {
    const [, epoch, release, suffix] = /^(\d+!)?([\d.]*?\d)((?:a|b|rc|\.post|\.dev)\d+)?$/.exec(v) as RegExpExecArray;
    const longer = release.split('.').length < 5 ? `${release}.0` : release;
    return `${epoch ?? (below(2) === 0 ? '0!' : '')}${longer}${suffix ?? ''}`;
  }
  if (ecosystem === 'crane') {
    const [head, revision] = v.split('-');
    const spelled = head.includes(':') ? head : below(2) === 0 ? `0:${head}` : head;
    return revision === undefined && below(2) === 0 ? `${spelled}-0` : revision === undefined ? spelled : `${spelled}-${revision}`;
  }
  return v;
}
