// A value written in a tag's attribute, such as a file's path or name, can hold any character, so
// quotes, angle brackets, ampersands and control characters become character references.
export const asAttribute = (text: string) => text.replace(/[&"<>\p{Cc}]/gu, (character) => `&#${character.codePointAt(0)};`);
