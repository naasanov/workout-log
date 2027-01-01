// How the chat shows the assistant's tool calls. A tool missing here gets a label made from its name.

/** Internal math the chat never shows or stores. */
export const HIDDEN_ASSISTANT_TOOLS: readonly string[] = ['calculator', 'convert_to_grams'];

/** "search_foods" to "Search foods". */
export function toolLabel(name: string): string {
  const words = name.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
