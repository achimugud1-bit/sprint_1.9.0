/** Turn a markdown reply into plain sentences for the voice. Pure, unit-tested. */
export function speakable(md: string, max = 1500): string {
  const text = md
    .replace(/```[\s\S]*?(```|$)/g, ' Code is in the chat. ')
    .replace(/<br\s*\/?>/gi, ', ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/^\s*\|?[\s:|-]{3,}\|?\s*$/gm, '')
    .replace(/\|/g, ', ')
    .replace(/^\s*(#{1,6}|>|[-*•]\s+(\[[ xX]\])?)\s*/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  return end > max / 2 ? cut.slice(0, end + 1) : cut;
}
