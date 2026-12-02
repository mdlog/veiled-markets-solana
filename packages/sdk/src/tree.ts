// The program's commitment trees (ARCHITECTURE §2, §12 F-02): depth 20, append-only, leaves inserted in pairs, empty
// leaf 0, zeros[i+1] = P(zeros[i], zeros[i]). Trees roll over: tree `id` is the PDA ["tree", id u32 LE]; when the
// active tree fills up the program opens id + 1. Closed trees keep their roots, so their notes stay spendable, and
// one proof spends notes of one tree (one root). Keeps every node, so a pair insert costs 20 Poseidon hashes and a
// path is a lookup. Memory: about 2 nodes per leaf.
import { poseidon2 } from 'poseidon-lite';
import { assertField } from './bytes.js';
import { TREE_DEPTH } from './constants.js';

export interface MerklePath {
  /** Sibling at each level, leaf level first. */
  pathElements: bigint[];
  /** 0 when the node is the left child at that level, 1 when it is the right child. */
  pathIndices: number[];
}

const zerosCache = new Map<number, bigint[]>();
/** zeros[0] = 0, zeros[i+1] = P(zeros[i], zeros[i]); zeros[depth] is the empty root. */
export function zeroHashes(depth = TREE_DEPTH): bigint[] {
  let z = zerosCache.get(depth);
  if (!z) {
    z = [0n];
    for (let i = 0; i < depth; i++) z.push(poseidon2([z[i] as bigint, z[i] as bigint]));
    zerosCache.set(depth, z);
  }
  return z;
}

/** Path of a dummy input (amount 0): the circuit does not check it. */
export const emptyPath = (depth = TREE_DEPTH): MerklePath => ({
  pathElements: Array<bigint>(depth).fill(0n),
  pathIndices: Array<number>(depth).fill(0),
});

export interface TreeOptions {
  /** The program's tree id (u32): `["tree", id u32 LE]`. Required: a proof names the tree its root comes from. */
  id: number;
  depth?: number;
}

const assertTreeId = (id: unknown): number => {
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id > 0xffff_ffff) {
    throw new RangeError('tree id (u32) required: new IncrementalTree({ id }) / IncrementalTree.fromLeaves(leaves, { id })');
  }
  return id;
};

export class IncrementalTree {
  /** The program's tree id. */
  readonly id: number;
  readonly depth: number;
  private readonly zeros: bigint[];
  /** levels[0] = leaves, levels[depth] = [root] once non-empty. */
  private readonly levels: bigint[][];

  constructor(opts: TreeOptions) {
    const depth = opts?.depth ?? TREE_DEPTH;
    this.id = assertTreeId(opts?.id);
    if (!Number.isInteger(depth) || depth < 1 || depth > 32) throw new RangeError('depth');
    this.depth = depth;
    this.zeros = zeroHashes(depth);
    this.levels = Array.from({ length: depth + 1 }, () => [] as bigint[]);
  }

  /** Tree `opts.id` holding `leaves` (an even number, in insertion order). */
  static fromLeaves(leaves: Iterable<bigint>, opts: TreeOptions): IncrementalTree {
    const t = new IncrementalTree(opts);
    const all = [...leaves];
    if (all.length % 2 !== 0) throw new Error('leaves come in pairs');
    for (let i = 0; i < all.length; i += 2) t.insertPair(all[i] as bigint, all[i + 1] as bigint);
    return t;
  }

  /** Number of leaves (the program's next_index). */
  get size(): number {
    return (this.levels[0] as bigint[]).length;
  }

  get capacity(): number {
    return 2 ** this.depth;
  }

  leaves(): readonly bigint[] {
    return this.levels[0] as bigint[];
  }

  leaf(index: number): bigint {
    const v = (this.levels[0] as bigint[])[index];
    if (v === undefined) throw new RangeError(`leaf ${index} is not in the tree`);
    return v;
  }

  /** Index of the first leaf equal to `value`, or -1. */
  indexOf(value: bigint): number {
    return (this.levels[0] as bigint[]).indexOf(value);
  }

  /** Appends (left, right) at the next even index and returns that index (the program's `insert_pair`). */
  insertPair(left: bigint, right: bigint): number {
    const index = this.size;
    if (index + 2 > this.capacity) throw new Error('tree is full');
    const leaves = this.levels[0] as bigint[];
    leaves.push(assertField(left, 'leaf'), assertField(right, 'leaf'));
    let idx = index >> 1;
    let node = poseidon2([left, right]);
    (this.levels[1] as bigint[])[idx] = node;
    for (let level = 1; level < this.depth; level++) {
      const layer = this.levels[level] as bigint[];
      const parent = idx >> 1;
      const l = layer[parent * 2] as bigint;
      const r = layer[parent * 2 + 1] ?? (this.zeros[level] as bigint);
      node = poseidon2([l, r]);
      (this.levels[level + 1] as bigint[])[parent] = node;
      idx = parent;
    }
    return index;
  }

  root(): bigint {
    return this.size === 0 ? (this.zeros[this.depth] as bigint) : ((this.levels[this.depth] as bigint[])[0] as bigint);
  }

  /** Merkle path of the leaf at `index` against the current root. */
  pathFor(index: number): MerklePath {
    if (!Number.isInteger(index) || index < 0 || index >= this.size) throw new RangeError(`leaf ${index} is not in the tree`);
    const pathElements: bigint[] = [];
    const pathIndices: number[] = [];
    let idx = index;
    for (let level = 0; level < this.depth; level++) {
      pathElements.push((this.levels[level] as bigint[])[idx ^ 1] ?? (this.zeros[level] as bigint));
      pathIndices.push(idx & 1);
      idx >>= 1;
    }
    return { pathElements, pathIndices };
  }

  clone(): IncrementalTree {
    const t = new IncrementalTree({ id: this.id, depth: this.depth });
    this.levels.forEach((layer, i) => {
      (t.levels[i] as bigint[]).push(...layer);
    });
    return t;
  }
}

/** Root that `leaf` with `path` hashes to (the circuit's MerkleRoot). */
export function rootFromPath(leaf: bigint, path: MerklePath): bigint {
  let cur = leaf;
  path.pathElements.forEach((sibling, i) => {
    cur = path.pathIndices[i] === 1 ? poseidon2([sibling, cur]) : poseidon2([cur, sibling]);
  });
  return cur;
}

/** A leaf with its position, as the indexer serves it (wallet.TreeLeaf has this shape). */
export interface PositionedLeaf {
  tree: number;
  index: number;
  commitment: bigint;
}

/** Every tree the program has opened, rebuilt from positioned leaves (any order, several trees). */
export class TreeSet {
  private readonly trees = new Map<number, IncrementalTree>();

  /**
   * Groups `leaves` by tree and rebuilds each tree. Each tree's indices must run 0..n-1 with no gap (n even): a
   * partial page would give a wrong root, so it is refused rather than guessed.
   */
  static fromLeaves(leaves: Iterable<PositionedLeaf>, depth = TREE_DEPTH): TreeSet {
    const byTree = new Map<number, PositionedLeaf[]>();
    for (const l of leaves) {
      const id = assertTreeId(l.tree);
      let list = byTree.get(id);
      if (!list) byTree.set(id, (list = []));
      list.push(l);
    }
    const set = new TreeSet();
    for (const [id, list] of [...byTree].sort((a, b) => a[0] - b[0])) {
      list.sort((a, b) => a.index - b.index);
      list.forEach((l, i) => {
        if (l.index !== i) throw new Error(`tree ${id}: leaf ${i} is missing (got index ${l.index}); fetch every leaf of the tree`);
      });
      set.trees.set(id, IncrementalTree.fromLeaves(list.map((l) => l.commitment), { id, depth }));
    }
    return set;
  }

  /** The tree with this id; throws if no leaf of it was given. */
  get(id: number): IncrementalTree {
    const t = this.trees.get(id);
    if (!t) throw new RangeError(`tree ${id} is not in this set`);
    return t;
  }

  has(id: number): boolean {
    return this.trees.has(id);
  }

  /** Tree ids, ascending. */
  ids(): number[] {
    return [...this.trees.keys()].sort((a, b) => a - b);
  }
}
