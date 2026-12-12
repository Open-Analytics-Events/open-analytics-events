/** Count each batch item's original UTF-8 bytes after JSON.parse has checked the syntax. */
export function batchItemBytes(json: string): number[] {
  // Match a whole string, a structural token, or an unquoted literal. This keeps braces, brackets
  // and commas inside string values from affecting nesting, and preserves each token's source offset.
  const tokens = json.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}[\],:]|[^\s{}[\],:"]+/g);
  tokens.next(); // Opening brace of the envelope.

  function valueEnd(first: RegExpMatchArray): number {
    let last = first;
    let depth = first[0] === "[" || first[0] === "{" ? 1 : 0;
    while (depth > 0) {
      last = tokens.next().value!;
      if (last[0] === "[" || last[0] === "{") depth++;
      if (last[0] === "]" || last[0] === "}") depth--;
    }
    return last.index! + last[0].length;
  }

  let sizes: number[] = [];
  for (let key = tokens.next().value; key && key[0] !== "}"; key = tokens.next().value) {
    tokens.next(); // Colon.
    const value = tokens.next().value!;
    if (JSON.parse(key[0]) === "batch" && value[0] === "[") {
      sizes = []; // JSON.parse takes the last occurrence of a repeated key.
      for (let item = tokens.next().value!; item[0] !== "]"; item = tokens.next().value!) {
        const end = valueEnd(item);
        sizes.push(Buffer.byteLength(json.slice(item.index!, end)));
        if (tokens.next().value![0] === "]") break;
      }
    } else {
      valueEnd(value);
    }
    if (tokens.next().value![0] === "}") break;
  }
  return sizes;
}
