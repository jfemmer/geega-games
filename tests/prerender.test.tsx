import { existsSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { pagesReady, renderPage, routeModuleFor } from "../src/prerender";
import { seoRoutes } from "../src/seo/routes";
import { SITE_JSON_LD } from "../src/seo/site";

// Pages load on demand; the prerender renders them only once all are loaded.
beforeAll(() => pagesReady, 60_000);

// Runs in vitest's default node environment — no window, no document — which
// is exactly the build-time prerender's situation. If any storefront page,
// provider or the header/footer starts touching browser globals during
// render, this fails here instead of failing the Vercel build.

describe("build-time prerender", () => {
  it.each(seoRoutes().map((r) => r.path))("renders %s with its own SEO metadata", (path) => {
    const { html, seo } = renderPage(path);
    expect(seo, "page must call useSEO").not.toBeNull();
    expect(seo?.path).toBe(path);
    expect(seo?.noIndex).toBeFalsy();
    expect(seo?.title.length).toBeGreaterThan(10);
    expect(seo?.description.length).toBeGreaterThan(50);
    expect(html).toMatch(/<h1[\s>]/);
    // Real content, not a loading shell — the whole point of prerendering.
    expect(html).toContain('<header class="gg-header"');
    expect(html).toContain('<footer class="footer"');
  });

  it("says on /about who runs Geega Games and introduces Marvel, in the owner's words", () => {
    const { html, seo } = renderPage("/about");
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("run by Jacob Femmer through Geega Games LLC");
    expect(text).toContain("Meet Marvel");
    expect(text).toContain("The dog in our logo is Marvel, and Geega is her nickname.");
    // Jacob's photo of her, in every size the page asks for.
    expect(html).toContain('src="/marvel-720.jpg"');
    expect(html).toContain('alt="Marvel, a black-and-white dog with one blue eye');
    for (const file of ["marvel-480.webp", "marvel-720.webp", "marvel-960.webp", "marvel-720.jpg"]) {
      expect(existsSync(`public/${file}`), file).toBe(true);
      expect(html).toContain(`/${file}`);
    }
    expect(text).toContain("The similar name is a coincidence: Geega is the nickname of Marvel, the dog in our logo.");
    expect(text).toContain("Marvel is one of the sweetest dogs you’ll ever meet.");
    expect(text).toContain("I’ve modeled Geega Games after her.");
    expect(text).toContain("the best customer service we possibly can.");
    expect(seo?.description).toContain("run by Jacob Femmer");
    // No events right now (owner, 2026-10-27): nothing may claim them.
    expect(text).not.toMatch(/local events|booth|table at/i);
    expect(seo?.description).not.toMatch(/events/i);
  });

  it("names the owner in the business details search engines read, and claims no events", () => {
    const site = SITE_JSON_LD as { founder?: { name?: string }; description?: string };
    expect(site.founder).toEqual({ "@type": "Person", name: "Jacob Femmer" });
    expect(site.description).not.toMatch(/events/i);
  });

  it("renders the not-found page for an address the app doesn't have", () => {
    // What scripts/prerender.ts writes to dist/404.html comes from this
    // render: it must say it's not found, ask not to be indexed, and claim no
    // address (path: null → no canonical), whatever URL it stands in for.
    for (const path of ["/__not-found__", "/sell-magic-cards/atlantis", "/guides/nope", "/shop/sets/extra"]) {
      const { html, seo } = renderPage(path);
      expect(html, path).toContain("Page not found");
      expect(seo, path).toMatchObject({ title: "Page Not Found | Geega Games", path: null, noIndex: true });
    }
  });

  it("reports nothing for a card or set page, whose tags depend on data it hasn't loaded", () => {
    // These aren't prerendered (api/catalog-page.ts writes their tags per
    // request); a placeholder title must never be collected for them.
    for (const path of ["/shop/card/force-of-will", "/shop/set/mh2"]) {
      const { html, seo } = renderPage(path);
      expect(seo, path).toBeNull();
      expect(html, path).toContain('<header class="gg-header"');
    }
  });

  it("tells sellers on every partner-store page who makes the offer and that the store may pay us a fee", () => {
    for (const path of ["/sell-pokemon-cards", "/sell-one-piece-cards", "/sell-video-games"]) {
      const { html, seo } = renderPage(path);
      expect(html, path).toContain("vetted partner store");
      expect(html, path).toMatch(/may pay (Geega Games|us) a referral fee/);
      expect(seo?.description, path).toContain("partner store");
      // Retired 2026-10-11: it described one buyer, and leads now go to several stores.
      expect(html, path).not.toContain("very competitively");
      expect(seo?.description, path).not.toContain("very competitively");
    }
  });

  it("lists only the partner categories we have pages for on the sell hub", () => {
    const { html } = renderPage("/sell-cards-and-games");
    for (const path of ["/sell-my-collection", "/sell-pokemon-cards", "/sell-one-piece-cards", "/sell-video-games"]) {
      expect(html, path).toContain(`href="${path}"`);
    }
    expect(html).not.toMatch(/Yu-Gi-Oh|Lorcana|sports cards/i);
  });

  it("renders the partner program pages with their standards, fees and application forms", () => {
    const stores = renderPage("/for-stores").html;
    expect(stores).toContain("Collection leads for card and video game stores");
    expect(stores).toContain("What we ask of partner stores");
    expect(stores).toContain("finder’s fee only when you buy");
    expect(stores).toContain('id="apply"');
    const referrers = renderPage("/referral-partners").html;
    expect(referrers).toContain("Become a referral partner");
    expect(referrers).toContain("referral fee");
  });

  it("keeps the meetup and ship options on every area page", () => {
    const { html } = renderPage("/sell-magic-cards/kansas-city");
    expect(html).toContain('href="/sell?handoff=local"');
    expect(html).toContain('href="/sell?handoff=ship"');
    expect(html).toContain("Kansas City, MO");
  });

  it("lists Washington, MO as a St. Louis meetup location, with the nearby safe exchange spot", () => {
    const { html, seo } = renderPage("/sell-magic-cards/st-louis");
    const meetup = html.slice(html.indexOf("Where we meet"));
    expect(meetup).toContain("Washington, MO");
    expect(meetup).toContain("Union (near Washington, MO)");
    expect(meetup).toContain("Chesterfield");
    expect(html).toContain("Do you meet in Washington, MO?");
    expect(JSON.stringify(seo?.jsonLd)).toContain('"name":"Washington"');
  });

  it("offers the quick photo quote and the store-credit bonus on the Magic sell pages", () => {
    for (const path of ["/sell-my-collection", "/sell-magic-cards/st-louis"]) {
      const { html } = renderPage(path);
      expect(html, path).toContain('id="quick-quote"');
      expect(html, path).toContain('class="gg-credit-badge"');
      expect(html, path).toContain("gg-sticky-cta");
      expect(html, path).toContain("What you can count on");
    }
  });

  it("gives each referral page its research section and a phone call-to-action", () => {
    const expected: Record<string, string> = {
      "/sell-pokemon-cards": "Should you get your cards graded before selling?",
      "/sell-one-piece-cards": "One Piece prices move fast",
      "/sell-video-games": "Get a second offer before you trade in",
    };
    for (const [path, heading] of Object.entries(expected)) {
      const { html } = renderPage(path);
      expect(html, path).toContain(heading);
      expect(html, path).toContain('href="#tell-us"');
    }
  });

  it("never says Geega Games buys Pokémon, One Piece or video games itself", () => {
    for (const path of ["/sell-pokemon-cards", "/sell-one-piece-cards", "/sell-video-games"]) {
      const text = renderPage(path).html.replace(/<[^>]+>/g, " ");
      expect(text, path).not.toMatch(/\bwe buy (pok|one piece|video|games)/i);
      expect(text, path).toContain("Does Geega Games buy");
    }
  });

  it("answers sellers' worries on each referral page, with the promises and the form up front", () => {
    for (const path of ["/sell-pokemon-cards", "/sell-one-piece-cards", "/sell-video-games"]) {
      const { html } = renderPage(path);
      expect(html, path).toContain('class="gg-hero-points"');
      expect(html, path).toContain("Get my free offer");
      expect(html, path).toContain("Why not just sell it yourself?");
      expect(html, path).toContain("How to tell if an offer is fair");
      // Trust before the form; the comparisons for people still deciding after it.
      const trust = html.indexOf("What you can count on");
      const form = html.indexOf('id="tell-us"');
      const diy = html.indexOf("Why not just sell it yourself?");
      expect(trust, path).toBeGreaterThan(0);
      expect(trust, path).toBeLessThan(form);
      expect(form, path).toBeLessThan(diy);
    }
  });

  it("leads the Magic sell page with the photo form, then the steps, and the partner cross-sell after it", () => {
    // Form tracking (Dec 2026): the bulk page, form first, got every visitor started; this page,
    // with the form three phone screens down, got few. The form now follows the headline here too.
    const { html } = renderPage("/sell-my-collection");
    const hero = html.indexOf("<h1>");
    const steps = html.indexOf("<h2>How it works</h2>");
    const form = html.indexOf('id="quick-quote"');
    const partner = html.indexOf("Selling Pokémon, One Piece or video games too?");
    expect(hero).toBeGreaterThan(0);
    expect(hero).toBeLessThan(form);
    expect(form).toBeLessThan(steps);
    expect(steps).toBeLessThan(partner);
    expect(html).toContain("Get my free offer");
    expect(html).toContain('href="#reviews"');
  });

  it("groups the guides index by topic and cross-links guides from their topic's sell page", () => {
    const index = renderPage("/guides").html;
    const order = ["Magic: The Gathering", "Pokémon", "Video games"].map((h) =>
      index.indexOf(`<h2>${h}</h2>`),
    );
    expect(order.every((i) => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));

    expect(renderPage("/sell-pokemon-cards").html).toContain(
      'href="/guides/are-my-old-pokemon-cards-worth-anything"',
    );
    expect(renderPage("/sell-video-games").html).toContain(
      'href="/guides/are-my-old-video-games-worth-money"',
    );
  });

  // The owner's confirmed payout terms (src/store/lib/buyTerms.ts, 2026-11-02).
  it("states the payout rates and the 24-hour promise on the main sell page", () => {
    const { html, seo } = renderPage("/sell-my-collection");
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(seo?.title).toBe("Sell Magic Cards & MTG Collections: Offer in 24 Hours | Geega Games");
    expect(text).toContain("Sell your Magic: The Gathering cards or collection");
    expect(text).toContain("How we price your cards");
    expect(text).toContain("Up to 70%");
    expect(text).toContain("of TCG low, in store credit");
    expect(text).toContain("singles worth $15 or more");
    expect(text).toContain("An offer within 24 hours");
    // The form says what we pay in one line (the owner's confirmed rates) and links to the pricing box below it.
    const formSection = html.slice(html.indexOf('id="quick-quote"'), html.indexOf("<h2>How it works</h2>"));
    expect(formSection.replace(/<[^>]+>/g, "")).toContain(
      "On singles you ship to us, we pay up to 70% of TCG low by PayPal, or 80% in store credit on singles worth $15+",
    );
    expect(formSection).toContain('href="#how-we-price"');
    expect(html.indexOf('id="quick-quote"')).toBeLessThan(html.indexOf('id="how-we-price"'));
  });

  it("no longer promises \"20% more\" in store credit on any page", () => {
    for (const { path } of seoRoutes()) {
      const text = renderPage(path).html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      expect(text, path).not.toMatch(/20% more|\+20%|credit bonus/i);
    }
  });

  it("publishes the fair-offer guide and links it from the guides index", () => {
    const { html, seo } = renderPage("/guides/fair-offer-for-magic-cards");
    expect(seo?.title).toContain("Fair Offer for MTG Cards");
    expect(html).toContain("Signs an offer is a lowball");
    expect(html).toContain('href="/sell-my-collection"');
    expect(renderPage("/guides").html).toContain('href="/guides/fair-offer-for-magic-cards"');
  });

  // scripts/prerender.ts adds a modulepreload for each page's chunk from these
  // source paths; a wrong path would fail the build there, this fails first.
  it("knows the source module of every prerendered page", () => {
    for (const { path } of seoRoutes()) {
      const src = routeModuleFor(path);
      expect(src, path).toMatch(/^src\/store\/pages\/\w+\.tsx$/);
      expect(existsSync(src as string), `${path}: ${src}`).toBe(true);
    }
    expect(routeModuleFor("/kiosk")).toBe("src/store/pages/KioskPage.tsx");
  });
});
