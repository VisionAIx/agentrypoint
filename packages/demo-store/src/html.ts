import { type Product, STORE_NAME } from './catalogue.ts';

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escape text for use in HTML content or a double-quoted attribute. */
export function esc(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

/**
 * A block of structured data. It is data and never runs, so the page's policy has nothing to allow.
 * `<` is written as an escape: no text in it can end the block.
 */
export function structuredData(value: unknown): string {
  return `<script type="application/ld+json">${JSON.stringify(value).replaceAll('<', '\\u003c')}</script>`;
}

const CSS = `
*,*::before,*::after{box-sizing:border-box}
html{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1c2421;background:#faf9f6;line-height:1.5}
body{margin:0}
a{color:#0f5d4e}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid #b8741a;outline-offset:2px}
.skip{position:absolute;left:-999px;top:0;background:#fff;padding:.5rem 1rem}
.skip:focus{left:.5rem;top:.5rem;z-index:10}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
header.site{display:flex;flex-wrap:wrap;gap:1rem;align-items:center;justify-content:space-between;padding:1rem 1.5rem;background:#fff;border-bottom:1px solid #d9ddd8}
.brand{font-size:1.35rem;font-weight:700;letter-spacing:.02em;text-decoration:none;color:#16302a}
header.site form{display:flex;gap:.5rem}
header.site nav{display:flex;gap:1.25rem}
main{max-width:62rem;margin:0 auto;padding:1.5rem}
footer.site{max-width:62rem;margin:2rem auto;padding:1rem 1.5rem;color:#4f5b56;font-size:.9rem;border-top:1px solid #d9ddd8}
h1{font-size:1.7rem;margin:.25rem 0 1rem}
h2{font-size:1.2rem;margin:1.5rem 0 .5rem}
.grid{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(12rem,1fr));gap:1.25rem}
.card{background:#fff;border:1px solid #d9ddd8;border-radius:.5rem;padding:1rem}
.card a{display:block;font-weight:600;text-decoration:none}
.card a:hover{text-decoration:underline}
.card svg,.hero svg{display:block;width:100%;height:auto;background:#eef0ec;border-radius:.4rem;margin-bottom:.6rem}
.price{font-variant-numeric:tabular-nums;color:#33403b;margin:.2rem 0}
.product{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:2rem}
@media(max-width:40rem){.product{grid-template-columns:1fr}}
label{display:block;font-weight:600;margin:.9rem 0 .25rem}
input,select{font:inherit;padding:.5rem .6rem;border:1px solid #6d7a74;border-radius:.3rem;background:#fff;color:inherit;max-width:100%}
input[type=number]{width:5rem}
.field input{width:22rem}
button,.button{font:inherit;font-weight:600;display:inline-block;padding:.6rem 1.1rem;border:1px solid #0f5d4e;border-radius:.3rem;background:#0f5d4e;color:#fff;cursor:pointer;text-decoration:none}
button.plain{background:#fff;color:#0f5d4e}
.actions{margin-top:1.25rem;display:flex;gap:1rem;align-items:center;flex-wrap:wrap}
table{border-collapse:collapse;width:100%;background:#fff}
th,td{text-align:left;padding:.6rem .75rem;border-bottom:1px solid #d9ddd8}
.error{color:#a3271b;font-weight:600;margin:.25rem 0 0}
.notice{background:#fff;border:1px solid #d9ddd8;border-left:4px solid #b8741a;padding:1rem;border-radius:.3rem}
.review{background:#fff;border:1px solid #d9ddd8;border-radius:.4rem;padding:.8rem 1rem;margin:.6rem 0}
.review p{margin:.2rem 0}
.field-bad{border:2px solid #c0392b}
.swatches{display:flex;gap:.6rem;margin:.9rem 0;border:0;padding:0}
.swatch{display:inline-flex;align-items:center;justify-content:center;width:3rem;height:3rem;border:1px solid #6d7a74;border-radius:.3rem;background:#fff;cursor:pointer;margin:0}
.swatch input{position:absolute;opacity:0}
.swatch:has(input:checked){border:3px solid #0f5d4e}
.icon-button{padding:.6rem .8rem;line-height:0}
.cc-wall{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;background:rgba(15,25,20,.78)}
.cc-box{background:#fff;max-width:30rem;margin:1rem;padding:1.5rem;border-radius:.6rem}
.cc-title{font-size:1.2rem;font-weight:700;margin:0 0 .5rem}
.cc-actions{display:flex;gap:1rem;margin-top:1rem}
.cc-btn{display:inline-block;width:2.75rem;height:2.75rem;border-radius:50%;cursor:pointer;background-color:#0f5d4e;background-position:center;background-repeat:no-repeat;background-size:1.2rem}
.cc-yes{background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M4 12l5 5L20 6' fill='none' stroke='%23fff' stroke-width='3'/%3E%3C/svg%3E")}
.cc-no{background-color:#5d6964;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M5 5l14 14M19 5L5 19' fill='none' stroke='%23fff' stroke-width='3'/%3E%3C/svg%3E")}
`;

const SHAPES: Record<Product['shape'], string> = {
  top: 'M70 40 L95 30 Q110 44 125 30 L150 40 L180 70 L160 92 L146 80 L146 170 L74 170 L74 80 L60 92 L40 70 Z',
  trousers: 'M78 28 L142 28 L152 172 L118 172 L110 80 L102 172 L68 172 Z',
  cap: 'M60 120 Q60 62 112 62 Q160 62 162 116 L196 128 Q160 140 60 126 Z',
};

/** A plain drawing of the product. Pass a label to expose it as an image; otherwise it is decorative. */
export function productDrawing(product: Product, label?: string): string {
  const a11y = label ? `role="img" aria-label="${esc(label)}"` : 'aria-hidden="true" focusable="false"';
  return `<svg ${a11y} viewBox="0 0 220 200" width="220" height="200"><path d="${SHAPES[product.shape]}" fill="${product.colour}" stroke="#16302a" stroke-width="3" stroke-linejoin="round"/></svg>`;
}

export interface PageOptions {
  /** `/f/<fault>`: every link on the page starts with it. */
  prefix: string;
  title: string;
  body: string;
  basketCount: number;
  /** Markup appended after the page content, such as an overlay. */
  after?: string;
  query?: string;
}

export function page(options: PageOptions): string {
  const { prefix, title, body, basketCount } = options;
  const basketLabel = `Basket (${basketCount} ${basketCount === 1 ? 'item' : 'items'})`;
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="agentrypoint-sandbox" content="none">
<title>${esc(title)} | ${esc(STORE_NAME)}</title>
<style>${CSS}</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site">
<a class="brand" href="${prefix}/">${esc(STORE_NAME)}</a>
<form role="search" method="get" action="${prefix}/search">
<label class="vh" for="q">Search products</label>
<input id="q" name="q" type="search" value="${esc(options.query ?? '')}">
<button type="submit">Search</button>
</form>
<nav aria-label="Main">
<a href="${prefix}/">Shop</a>
<a href="${prefix}/cart">${basketLabel}</a>
</nav>
</header>
<main id="main">
${body}
</main>
<footer class="site">
<p>${esc(STORE_NAME)} is a demo shop for AgentryPoint. Nothing here is for sale and no payment is ever taken.</p>
</footer>
${options.after ?? ''}
</body>
</html>`;
}

/** A bare page with no shop furniture, for the index and the bot challenge. */
export function barePage(title: string, body: string): string {
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main id="main">
${body}
</main>
</body>
</html>`;
}
