/** Message templates — Part 3, Appendix A (verbatim). */

export const TEMPLATES = {
  freeOffer: `Hi [name]. I was looking at [store link] and noticed [one specific problem, e.g. your mobile menu covers the add-to-cart button].

I can fix exactly that in about 2 hours, free, in exchange for a short testimonial and permission to show before/after screenshots.

I am a registered Shopify Partner building my portfolio, so I would use collaborator access - I never need your password.

Want me to take a look this week? - David`,

  paidOffer: `Hi [name]. On [store link] I noticed [specific problem]. I fixed the same class of issue for [testimonial store]: [measurable result].

I can fix yours in about [hours] for $[price], delivered by [day]. I am a Shopify Partner and I work via collaborator access.

If useful, here is my portfolio: [link]. - David`,

  proposalSkeleton: `Line 1: Restate their exact problem in your own words.
Line 2: The fix you will do and how long it takes.
Line 3: One proof link (LumenWick or a testimonial store).
Line 4: Price, availability, and one question that invites a reply.`,
};

export const TEMPLATE_LIST = [
  { id: 'freeOffer', name: 'Template 1: Free testimonial offer (Phase 0-1)', body: TEMPLATES.freeOffer },
  { id: 'paidOffer', name: 'Template 2: Paid offer (after testimonials exist)', body: TEMPLATES.paidOffer },
  { id: 'proposalSkeleton', name: 'Template 3: Upwork proposal skeleton (under 120 words)', body: TEMPLATES.proposalSkeleton },
];
