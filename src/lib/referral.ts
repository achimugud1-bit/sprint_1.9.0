/**
 * Validates the Shopify Partner referral link the user pastes in Settings.
 * Returns the trimmed link as typed. Throws a plain-English message when it is not usable.
 */
export function validateReferralLink(input: string): string {
  const value = (input ?? '').trim();
  if (!value) throw new Error('Paste your Shopify Partner referral link first.');
  if (value.length > 300) throw new Error('That link is too long. Check that you pasted only the link.');
  if (/\s/.test(value)) throw new Error('The link must not contain spaces. Paste only the link.');
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('That is not a full link. It must start with https://'); }
  if (url.protocol !== 'https:' || !url.hostname.includes('.')) {
    throw new Error('The link must start with https:// and include a site name.');
  }
  return value;
}
