// Central place for business + policy links used in the footer and metadata.
//
// IMPORTANT: These are intentionally placeholders. Do NOT treat any value here
// as a real published policy until you (the owner) fill it in. Links that are
// not ready are rendered as clearly-labeled "coming soon" items rather than
// dead links or invented content.

export type FooterLink = {
  label: string;
  href?: string; // when undefined -> rendered as "coming soon", not clickable
};

export const SITE = {
  name: "Geega Games",
  // Set VITE_PUBLIC_SITE_URL in your env; falls back to the production domain.
  url:
    (import.meta.env.VITE_PUBLIC_SITE_URL as string | undefined) ??
    "https://geega-games.com",
  tagline: "Magic: The Gathering singles",
  // Set this to a real, monitored inbox before launch, then it will render.
  // Leave empty to hide the support line entirely (no fake address shown).
  supportEmail: (import.meta.env.VITE_SUPPORT_EMAIL as string | undefined) ?? "",
} as const;

// Footer link groups. Fill in hrefs as real pages/policies are published.
export const FOOTER_GROUPS: { title: string; links: FooterLink[] }[] = [
  {
    title: "Shop",
    links: [
      { label: "Browse singles", href: "/shop" },
      { label: "Shop by set", href: "/shop/sets" },
      { label: "New arrivals", href: "/shop?sort=newest" },
    ],
  },
  {
    title: "Sell",
    links: [
      { label: "Sell your collection", href: "/sell-my-collection" },
      { label: "Sell bulk cards", href: "/sell-bulk-mtg-cards" },
      { label: "Bulk card calculator", href: "/mtg-bulk-calculator" },
      { label: "Collection sorting", href: "/collection-sorting" },
      { label: "Sell cards in St. Louis", href: "/sell-magic-cards/st-louis" },
      { label: "Sell Pokémon cards", href: "/sell-pokemon-cards" },
      { label: "Sell One Piece cards", href: "/sell-one-piece-cards" },
      { label: "Sell video games", href: "/sell-video-games" },
      { label: "All cards & games", href: "/sell-cards-and-games" },
      { label: "Seller guides", href: "/guides" },
    ],
  },
  {
    title: "Partners",
    links: [
      { label: "For stores: get collection leads", href: "/for-stores" },
      { label: "Referral partners", href: "/referral-partners" },
    ],
  },
  {
    title: "Help",
    links: [
      { label: "Track your order", href: "/track-order" },
      { label: "About us", href: "/about" },
      { label: "Contact", href: "/contact" },
      { label: "Shipping", href: "/shipping" },
      { label: "Returns & refunds", href: "/returns" },
      { label: "Card-condition guide", href: "/condition-guide" },
    ],
  },
  {
    title: "Legal",
    links: [
      { label: "Privacy policy", href: "/privacy" },
      { label: "Terms of service", href: "/terms" },
    ],
  },
];
