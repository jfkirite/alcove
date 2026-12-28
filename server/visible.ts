// Some characters can't be seen, and some turn the reading direction around. With them a name or a command can look
// like another one, so wherever the user decides, they are shown as marks such as [U+202E].

/** Where such a character belongs to ordinary text, and is left as it is. */
const USUAL = [
  /[\n\r\t]/,
  // Emoji, and a number in a box: the number, a hidden character, and the box.
  /[\p{Extended_Pictographic}\p{Emoji_Modifier}]\ufe0f?[\ufe0e\ufe0f\u200d]|[0-9#*]\ufe0f(?=\u20e3)/u,
  // Languages such as Persian, Hindi and Malayalam need one of two joiners to write some words.
  /[\p{sc=Arab}\p{sc=Deva}\p{sc=Beng}\p{sc=Guru}\p{sc=Gujr}\p{sc=Orya}\p{sc=Taml}\p{sc=Telu}\p{sc=Knda}\p{sc=Mlym}\p{sc=Sinh}\p{sc=Khmr}]\p{M}*[\u200c\u200d]/u,
].map(r => r.source)
const HIDDEN = new RegExp(`[\\p{Default_Ignorable_Code_Point}\\p{Control}\\u2028\\u2029](?<!${USUAL.join('|')})`, 'gu')
export const visible = (text: string) =>
  text.replace(HIDDEN, c => `[U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`)
