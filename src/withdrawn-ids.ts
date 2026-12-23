export const WITHDRAWN_ID_WORDS = 512;
export const WITHDRAWN_ID_BITS = 32 * WITHDRAWN_ID_WORDS;

// Double hashing yields four positions with an odd stride across the bit set.
function positions(id: string): readonly number[] {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < id.length; index++) {
    const character = id.charCodeAt(index);
    first = Math.imul(first ^ character, 0x01000193);
    second = Math.imul(second + character, 0x85ebca6b);
  }
  const start = first ^ (first >>> 16);
  const stride = (second ^ (second >>> 16)) | 1;
  return [0, 1, 2, 3].map(index => (start + index * stride) & (WITHDRAWN_ID_BITS - 1));
}

export function countSetBits(words: readonly number[] | undefined): number {
  let count = 0;
  for (let word of words ?? []) {
    while (word !== 0) {
      word &= word - 1;
      count++;
    }
  }
  return count;
}

export function mayContainId(words: readonly number[] | undefined, id: string): boolean {
  return words !== undefined && positions(id).every(bit => Boolean(words[bit >>> 5]! & (1 << (bit & 31))));
}

export function rememberIds(words: readonly number[] | undefined, ids: readonly string[]): readonly number[] | undefined {
  if (ids.length === 0) return words;
  const updated = words?.slice() ?? Array<number>(WITHDRAWN_ID_WORDS).fill(0);
  for (const id of ids) {
    for (const bit of positions(id)) {
      const word = bit >>> 5;
      updated[word] = (updated[word]! | (1 << (bit & 31))) >>> 0;
    }
  }
  return updated;
}
