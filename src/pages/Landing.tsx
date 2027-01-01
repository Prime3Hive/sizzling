import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { MessageCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { INSTAGRAM_HANDLE, INSTAGRAM_URL, portalHref, whatsappLink } from "@/config/site";
import {
  landingFromPrices, landingPlatters, landingSections, sauces, thursdaySpecial, yajiBlends, yajiPrice,
} from "@/lib/landingMenu";
import { MessageForm, NewsletterForm } from "@/components/landing/LandingForms";

// The public home page, shown at the root of sizzlingspicesng.com (and at
// /home anywhere else, for previewing). The menu, prices and platters come
// from the portal's own catalogue. No login, nothing private.
//
// Left out until the owner supplies them: product photos, the founding story
// and opening hours.

const TITLE = "Sizzling Spices: finger foods, chargrills, yaji and sauces in Abuja";
const DESCRIPTION =
  "Samosas, rolls and puffs, chargrilled suya and skewers, wings, platters, and our own yaji and sauces. Order on WhatsApp from Kado Estate, Abuja.";

const wrap = "mx-auto w-full max-w-[1180px] px-5 sm:px-6";
const h2 = "font-display text-[32px] font-bold leading-[1.1] text-balance sm:text-[40px]";
const eyebrow = "text-[13px] font-bold uppercase tracking-[0.06em] text-brand-soft-foreground";
const primaryBtn =
  "inline-flex min-h-12 items-center gap-2.5 rounded-[14px] bg-primary px-6 text-base font-bold text-primary-foreground transition-[filter] hover:brightness-110";
const quietBtn =
  "inline-flex min-h-12 items-center rounded-[14px] border border-input bg-card px-6 text-base font-bold text-foreground transition-colors hover:border-primary";

const KITCHEN = [
  { title: "Fresh and frozen snacks", text: "Beef and chicken samosas, vegetable and chicken rolls, money bags and blazing puffs." },
  { title: "Chargrills and seafood", text: "Chicken and beef suya, kebabs, teriyaki and kofta skewers, prawns and fish in batter." },
  { title: "Wings and drumsticks", text: "Hot and spicy, adobo, French onion or barbeque wings, and BBQ drumsticks in two sizes." },
  { title: "Yaji, sauces and salads", text: "Four yaji blends, adobo and sweet chilli sauces, cream of garlic, and fresh salads." },
];

function WhatsAppButton({ text, label = "Order on WhatsApp", className }: { text?: string; label?: string; className?: string }) {
  return (
    <a href={whatsappLink(text)} target="_blank" rel="noreferrer" className={cn(primaryBtn, className)}>
      <MessageCircle className="h-5 w-5" aria-hidden /> {label}
    </a>
  );
}

export default function Landing() {
  const sections = useMemo(landingSections, []);
  const platters = useMemo(landingPlatters, []);
  const from = useMemo(landingFromPrices, []);
  const special = useMemo(thursdaySpecial, []);
  const blends = useMemo(yajiBlends, []);
  const sauceList = useMemo(sauces, []);
  const [tab, setTab] = useState(sections[0]?.label ?? "");
  const current = sections.find((s) => s.label === tab) ?? sections[0];

  const host = typeof window === "undefined" ? "" : window.location.hostname;
  const portal = portalHref("/auth", host);

  // index.html describes the staff portal; this page describes the business.
  useEffect(() => {
    const beforeTitle = document.title;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    const beforeDescription = meta?.content ?? "";
    document.title = TITLE;
    if (meta) meta.content = DESCRIPTION;
    return () => {
      document.title = beforeTitle;
      if (meta) meta.content = beforeDescription;
    };
  }, []);

  return (
    <div id="top" className="min-h-screen bg-background text-foreground">
      <a href="#menu" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-card focus:px-3 focus:py-2">
        Skip to the menu
      </a>

      {/* Top bar */}
      <header className="sticky top-0 z-40 border-b bg-card/95 backdrop-blur">
        <div className={cn(wrap, "flex items-center justify-between gap-4 py-3")}>
          <a href="#top" className="flex items-center gap-2.5 font-display text-lg font-bold sm:text-xl">
            <img src="/icons/logo-64.png" srcSet="/icons/logo-64.png 1x, /icons/logo-128.png 2x" alt="" className="h-10 w-10 rounded object-contain" />
            Sizzling Spices
          </a>
          <nav aria-label="Main" className="hidden items-center gap-7 text-[15px] font-semibold lg:flex">
            {[["About", "#about"], ["Menu", "#menu"], ["Platters", "#platters"], ["Yaji and sauces", "#yaji"], ["Contact", "#contact"]].map(([label, href]) => (
              <a key={href} href={href} className="transition-colors hover:text-primary">{label}</a>
            ))}
          </nav>
          <div className="flex items-center gap-2.5">
            <a href={portal} className="hidden min-h-11 items-center rounded-xl border px-4 text-sm font-semibold text-muted-foreground transition-colors hover:border-primary hover:text-foreground sm:inline-flex">
              Staff portal
            </a>
            <a href={whatsappLink()} target="_blank" rel="noreferrer"
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground transition-[filter] hover:brightness-110">
              <MessageCircle className="h-[18px] w-[18px]" aria-hidden />
              <span className="max-sm:hidden">Order on WhatsApp</span>
              <span className="sm:hidden">Order</span>
            </a>
          </div>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="py-14 sm:py-20">
          <div className={cn(wrap, "grid items-center gap-10 lg:grid-cols-[1.15fr_1fr] lg:gap-12")}>
            <div className="flex flex-col gap-5">
              <span className="self-start rounded-full bg-brand-soft px-3 py-1.5 text-[13px] font-bold uppercase tracking-[0.05em] text-brand-soft-foreground">
                Kado Estate, Abuja
              </span>
              <h1 className="font-display text-[44px] font-extrabold leading-[1.02] tracking-tight text-balance sm:text-[68px]">
                Delectable finger foods, spices and more.
              </h1>
              <p className="max-w-[520px] text-lg leading-relaxed text-muted-foreground">
                Samosas, rolls and puffs, chargrilled suya and skewers, wings, salads, and our own yaji and sauces.
                Order a pack for the house or a platter for the party.
              </p>
              <div className="flex flex-wrap gap-3">
                <WhatsAppButton />
                <a href="#menu" className={quietBtn}>See the menu</a>
              </div>
              <p className="text-sm text-muted-foreground">
                Packs from {from.pack} · Platters from {from.platter} · Prices include VAT
              </p>
            </div>

            {/* A taste of the menu: the first item of each section. */}
            <div className="rounded-[28px] border bg-card p-6 shadow-card sm:p-8">
              <p className={eyebrow}>On the menu</p>
              <ul className="mt-4 divide-y">
                {sections.slice(0, 5).map((s) => (
                  <li key={s.label} className="flex items-baseline justify-between gap-4 py-3.5">
                    <span className="min-w-0">
                      <span className="block font-semibold">{s.items[0].name}</span>
                      <span className="block text-[13px] text-muted-foreground">{s.items[0].detail || s.label}</span>
                    </span>
                    <span className="whitespace-nowrap font-display text-lg font-bold text-primary">{s.items[0].price}</span>
                  </li>
                ))}
              </ul>
              {special && (
                <p className="mt-4 rounded-xl bg-foreground px-4 py-3 text-sm font-semibold text-background">
                  Thursday special: {special.name}, {special.price}
                </p>
              )}
            </div>
          </div>
        </section>

        {/* What we make */}
        <section className="border-y bg-card py-14 sm:py-[72px]">
          <div className={cn(wrap, "flex flex-col gap-9")}>
            <div className="flex max-w-[640px] flex-col gap-2.5">
              <h2 className={h2}>What comes out of our kitchen</h2>
              <p className="text-[17px] leading-relaxed text-muted-foreground">
                Four sides of the menu. Snacks and grills are sold by the pack, so you know exactly how many pieces you are getting.
              </p>
            </div>
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {KITCHEN.map((k, i) => (
                <div key={k.title} className="flex flex-col gap-3 rounded-[20px] border bg-background p-6">
                  <span className="font-display text-sm font-bold text-brand-soft-foreground" aria-hidden>0{i + 1}</span>
                  <h3 className="font-display text-[22px] font-bold leading-tight">{k.title}</h3>
                  <p className="text-[15px] leading-relaxed text-muted-foreground">{k.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* About */}
        <section id="about" className="scroll-mt-20 py-14 sm:py-20">
          <div className={cn(wrap, "grid items-center gap-10 lg:grid-cols-[1.2fr_1fr] lg:gap-12")}>
            <div className="flex flex-col gap-5">
              <p className={eyebrow}>About us</p>
              <h2 className={h2}>Small chops, yaji and sauces from Kado Estate, Abuja.</h2>
              <p className="text-[17px] leading-relaxed text-muted-foreground">
                Sizzling Spices makes small chops, chargrills, yaji spices and sauces. You can walk into the store,
                order ahead on WhatsApp, or book us to cater an event.
              </p>
            </div>
            <dl className="grid gap-3.5 sm:grid-cols-3 lg:grid-cols-1">
              {[
                ["23K", "followers on Instagram"],
                [String(blends.length), "yaji blends of our own"],
                [String(platters.length), "platter sizes for sharing"],
              ].map(([figure, label]) => (
                <div key={label} className="flex flex-col-reverse gap-0.5 rounded-2xl border bg-card px-5 py-4">
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="font-display text-[28px] font-extrabold text-primary">{figure}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        {/* Menu */}
        <section id="menu" className="scroll-mt-20 border-y bg-card py-14 sm:py-20">
          <div className={cn(wrap, "flex flex-col gap-7")}>
            <div className="flex flex-col gap-2.5">
              <h2 className={h2}>The menu</h2>
              <p className="text-[17px] text-muted-foreground">Prices include VAT. Packaging and delivery are extra.</p>
            </div>
            <div role="group" aria-label="Menu sections" className="flex flex-wrap gap-2">
              {sections.map((s) => (
                <button key={s.label} type="button" aria-pressed={s.label === current.label} onClick={() => setTab(s.label)}
                  className={cn(
                    "min-h-11 rounded-full border px-[18px] text-[15px] font-semibold transition-colors",
                    s.label === current.label
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-input bg-card text-foreground hover:border-primary",
                  )}>
                  {s.label}
                </button>
              ))}
            </div>
            <ul className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {current.items.map((item) => (
                <li key={item.name + item.price} className="flex items-center justify-between gap-4 rounded-2xl border bg-background px-5 py-[18px]">
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="font-bold">{item.name}</span>
                    {item.detail && <span className="text-[13px] text-muted-foreground">{item.detail}</span>}
                  </span>
                  <span className="whitespace-nowrap font-display text-xl font-bold text-primary">{item.price}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Platters */}
        <section id="platters" className="scroll-mt-20 bg-brand-soft py-14 sm:py-20">
          <div className={cn(wrap, "flex flex-col gap-8")}>
            <div className="flex max-w-[640px] flex-col gap-2.5">
              <h2 className={h2}>Platters for sharing</h2>
              <p className="text-[17px] leading-relaxed text-muted-foreground">
                A mix of samosas, rolls, puffs, wings, gizzard, kebabs and skewers on one tray. Pick the size that fits the room.
              </p>
            </div>
            <div className="grid gap-5 lg:grid-cols-3">
              {platters.map((p) => (
                <div key={p.name} className="flex flex-col gap-3.5 rounded-[22px] border bg-card p-7">
                  <span className={eyebrow}>{p.pieces} pieces</span>
                  <h3 className="font-display text-[26px] font-bold leading-tight">{p.name}</h3>
                  <p className="text-[15px] leading-relaxed text-muted-foreground">{p.contents}.</p>
                  <span className="mt-auto pt-2 font-display text-[32px] font-extrabold">{p.price}</span>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              <WhatsAppButton text="Hello Sizzling Spices, I would like to order a platter" label="Order a platter on WhatsApp" />
              <p className="text-[15px] text-muted-foreground">
                Just for one? Combo packs start at {from.comboLow} and go up to {from.comboHigh}.
              </p>
            </div>
          </div>
        </section>

        {/* Yaji and sauces */}
        <section id="yaji" className="scroll-mt-20 bg-foreground py-14 text-background sm:py-20">
          <div className={cn(wrap, "grid items-start gap-10 lg:grid-cols-2 lg:gap-12")}>
            <div className="flex flex-col gap-5">
              <p className="text-[13px] font-bold uppercase tracking-[0.06em] opacity-80">Our own blend</p>
              <h2 className="font-display text-[36px] font-bold leading-[1.08] sm:text-[44px]">Take the spice home.</h2>
              <p className="text-[17px] leading-relaxed opacity-85">
                Our own yaji, bottled. {blends.length} blends{yajiPrice() ? ` at ${yajiPrice()} a 250 g bottle` : ""}, plus the sauces we cook with.
              </p>
              <ul className="flex flex-wrap gap-2.5">
                {blends.map((b) => (
                  <li key={b} className="rounded-full border border-background/35 px-4 py-2.5 text-[15px] font-semibold">{b}</li>
                ))}
              </ul>
            </div>
            <div className="rounded-3xl border border-background/20 p-6 sm:p-8">
              <p className="text-[13px] font-bold uppercase tracking-[0.06em] opacity-80">Sauces</p>
              <ul className="mt-3 divide-y divide-background/15">
                {sauceList.map((s) => (
                  <li key={s.name} className="flex items-baseline justify-between gap-4 py-3.5">
                    <span className="font-semibold">{s.name}</span>
                    <span className="whitespace-nowrap font-display text-lg font-bold">{s.price}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* Feedback and mailing list */}
        <section className="py-14 sm:py-20">
          <div className={cn(wrap, "grid gap-5 lg:grid-cols-2")}>
            <div className="flex flex-col items-start gap-3.5 rounded-3xl bg-primary p-8 text-primary-foreground sm:p-9">
              <h2 className="font-display text-[28px] font-bold leading-tight sm:text-[32px]">Ordered from us? Tell us how it went.</h2>
              <p className="leading-relaxed opacity-90">Four quick taps, about 30 seconds. It goes straight to our team.</p>
              <Link to="/feedback" className="mt-1.5 inline-flex min-h-12 items-center rounded-[14px] bg-card px-[22px] text-base font-bold text-foreground transition-opacity hover:opacity-90">
                Rate your order
              </Link>
            </div>
            <div className="flex flex-col items-start gap-3.5 rounded-3xl border bg-card p-8 sm:p-9">
              <h2 className="font-display text-[28px] font-bold leading-tight sm:text-[32px]">New menu items and offers, by email.</h2>
              <p className="leading-relaxed text-muted-foreground">Join the mailing list for updates, offers and new menu announcements.</p>
              <div className="mt-1.5 w-full"><NewsletterForm /></div>
            </div>
          </div>
        </section>

        {/* Contact */}
        <section id="contact" className="scroll-mt-20 border-t bg-card py-14 sm:py-20">
          <div className={cn(wrap, "grid gap-10 lg:grid-cols-[1fr_1.1fr] lg:gap-12")}>
            <div className="flex flex-col gap-5">
              <h2 className={h2}>Order or get in touch</h2>
              <p className="text-[17px] leading-relaxed text-muted-foreground">
                The quickest way to order is WhatsApp. You can also call, or send a message and we will get back to you.
              </p>
              <WhatsAppButton className="self-start" />
              <dl className="mt-2 flex flex-col gap-4">
                {[
                  ["Phone", <><a href="tel:+2347011000453">0701 100 0453</a> · <a href="tel:+2348127575751">0812 757 5751</a></>],
                  ["Email", <a href="mailto:sizzlingspicesng@gmail.com" className="break-all">sizzlingspicesng@gmail.com</a>],
                  ["Address", "No 4 Ogbu E.O Street, off Abdurrahman Mora Street, Kado Estate, Abuja"],
                  ["Instagram", <a href={INSTAGRAM_URL} target="_blank" rel="noreferrer">@{INSTAGRAM_HANDLE}</a>],
                ].map(([label, value]) => (
                  <div key={label as string} className="flex flex-col gap-0.5 [&_a:hover]:underline [&_a]:text-primary">
                    <dt className="text-[13px] font-bold uppercase tracking-[0.05em] text-muted-foreground">{label}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <MessageForm />
          </div>
        </section>
      </main>

      <footer className="border-t py-7">
        <div className={cn(wrap, "flex flex-wrap items-center justify-between gap-3.5 text-sm text-muted-foreground")}>
          <span>© {new Date().getFullYear()} Sizzling Spices. All rights reserved.</span>
          <span className="flex flex-wrap gap-x-5 gap-y-2 [&_a:hover]:text-primary">
            <a href="#about">About</a>
            <a href="#menu">Menu</a>
            <a href="#contact">Contact</a>
            <Link to="/feedback">Feedback</Link>
            <a href={portal}>Staff portal</a>
          </span>
        </div>
      </footer>
    </div>
  );
}
