/**
 * The text without any of these characters at its end. One pass from the end: a regular expression
 * such as `/\/+$/` tries again from every character, and takes seconds on text made to be slow.
 */
export function dropTrailing(text: string, characters: string): string {
  let end = text.length;
  while (end > 0 && characters.includes(text.charAt(end - 1))) end--;
  return text.slice(0, end);
}
