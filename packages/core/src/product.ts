import { attr, decodeEntities, hasType, jsonLd, metaTags, pageTitle } from './html.js';
import type { Platform, Product, Variant } from './types.js';

function availabilityOf(value: unknown): boolean | null {
  if (typeof value !== 'string') return null;
  if (/InStock|LimitedAvailability|OnlineOnly|InStoreOnly/i.test(value)) return true;
  if (/OutOfStock|SoldOut|Discontinued|PreOrder|PreSale|BackOrder/i.test(value)) return false;
  return null;
}

function minor(price: unknown): number | null {
  const n = typeof price === 'number' ? price : typeof price === 'string' ? Number.parseFloat(price) : Number.NaN;
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

/** Shopify's handle from `/products/<handle>` (also under locale/collection prefixes). */
export function shopifyHandle(url: string): string | null {
  try {
    const match = /\/products\/([^/?#]+)/.exec(new URL(url).pathname);
    return match?.[1] ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

/** URL of Shopify's public product JSON (`/products/<handle>.js`) for a product page. */
export function shopifyProductJsonUrl(url: string): string | null {
  const handle = shopifyHandle(url);
  if (!handle) return null;
  const u = new URL(url);
  return `${u.origin}/products/${encodeURIComponent(handle)}.js`;
}

/** Read Shopify's `/products/<handle>.js` body. Prices there are already minor units. */
export function parseShopifyProductJson(body: string, url: string): Product | null {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(body) as Record<string, unknown>;
  } catch {
    return null;
  }
  const product = (data['product'] && typeof data['product'] === 'object' ? data['product'] : data) as Record<string, unknown>;
  if (!Array.isArray(product['variants'])) return null;
  const variants: Variant[] = (product['variants'] as Record<string, unknown>[]).map((v) => ({
    id: String(v['id']),
    title: typeof v['title'] === 'string' ? v['title'] : String(v['id']),
    available: typeof v['available'] === 'boolean' ? v['available'] : null,
    priceMinor: typeof v['price'] === 'number' ? v['price'] : minor(v['price']),
    sku: typeof v['sku'] === 'string' && v['sku'] ? v['sku'] : null,
  }));
  const image = typeof product['featured_image'] === 'string' ? product['featured_image'] : null;
  return {
    name: typeof product['title'] === 'string' ? product['title'] : null,
    url,
    handle: typeof product['handle'] === 'string' ? product['handle'] : shopifyHandle(url),
    productId: product['id'] !== undefined ? String(product['id']) : null,
    currency: null,
    image: image ? (image.startsWith('//') ? `https:${image}` : image) : null,
    variants,
    available: variants.some((v) => v.available === true) ? true : variants.every((v) => v.available === false) ? false : null,
  };
}

/** Product facts readable from the page itself: JSON-LD, Open Graph and cart forms. */
export function extractProduct(html: string, url: string, platform: Platform): Product {
  const meta = metaTags(html);
  let name: string | null = null;
  let image: string | null = null;
  let currency: string | null = null;
  let productId: string | null = null;
  const variants: Variant[] = [];

  for (const node of jsonLd(html)) {
    if (!hasType(node, 'Product') && !hasType(node, 'ProductGroup')) continue;
    name ??= typeof node['name'] === 'string' ? node['name'] : null;
    const img = node['image'];
    image ??= typeof img === 'string' ? img : Array.isArray(img) && typeof img[0] === 'string' ? img[0] : null;
    productId ??= typeof node['productID'] === 'string' ? node['productID'] : null;
    const offers = node['offers'];
    const list = (Array.isArray(offers) ? offers : offers && typeof offers === 'object' ? [offers] : []) as Record<string, unknown>[];
    for (const offer of list) {
      currency ??= typeof offer['priceCurrency'] === 'string' ? offer['priceCurrency'] : null;
      const sku = typeof offer['sku'] === 'string' ? offer['sku'] : typeof node['sku'] === 'string' ? node['sku'] : null;
      const offerUrl = typeof offer['url'] === 'string' ? offer['url'] : '';
      const variantFromUrl = /[?&]variant=(\d+)/.exec(offerUrl)?.[1] ?? null;
      variants.push({
        id: variantFromUrl ?? sku ?? String(variants.length + 1),
        title: typeof offer['name'] === 'string' ? offer['name'] : sku ?? 'Default',
        available: availabilityOf(offer['availability']),
        priceMinor: minor(offer['price']),
        sku,
      });
    }
  }

  name ??= meta.get('og:title') ?? pageTitle(html);
  image ??= meta.get('og:image') ?? null;
  currency ??= meta.get('product:price:currency') ?? meta.get('og:price:currency') ?? null;

  if (platform === 'woocommerce') {
    const button = /<(?:button|input)\b[^>]*name=["']add-to-cart["'][^>]*>/i.exec(html)?.[0];
    productId ??= (button && attr(button, 'value')) || /data-product_id=["'](\d+)["']/i.exec(html)?.[1] || null;
    const variationsAttr = /data-product_variations=(["'])([\s\S]*?)\1/i.exec(html)?.[2];
    if (variationsAttr) {
      try {
        const parsed = JSON.parse(decodeEntities(variationsAttr)) as Record<string, unknown>[];
        variants.length = 0;
        for (const v of parsed) {
          const attrs = v['attributes'] && typeof v['attributes'] === 'object' ? Object.values(v['attributes'] as object).join(' / ') : '';
          variants.push({
            id: String(v['variation_id']),
            title: attrs || String(v['variation_id']),
            available: typeof v['is_in_stock'] === 'boolean' ? v['is_in_stock'] : null,
            priceMinor: minor(v['display_price']),
            sku: typeof v['sku'] === 'string' && v['sku'] ? v['sku'] : null,
          });
        }
      } catch {
        /* keep JSON-LD variants */
      }
    }
    // A simple product adds to the cart by its product id, not its SKU.
    if (productId && variants.length <= 1 && !variationsAttr) {
      const only = variants[0];
      variants.length = 0;
      variants.push({ id: productId, title: only?.title ?? 'Default', available: only?.available ?? null, priceMinor: only?.priceMinor ?? null, sku: only?.sku ?? null });
    }
  }
  if (platform === 'bigcommerce') {
    const input = /<input\b[^>]*name=["']product_id["'][^>]*>/i.exec(html)?.[0];
    productId ??= input ? attr(input, 'value') : null;
  }

  const available = variants.some((v) => v.available === true)
    ? true
    : variants.length > 0 && variants.every((v) => v.available === false)
      ? false
      : null;

  return {
    name: name ? decodeEntities(name) : null,
    url,
    handle: platform === 'shopify' ? shopifyHandle(url) : null,
    productId,
    currency,
    image,
    variants,
    available,
  };
}

/** Prefer the platform feed's variants; keep page-only facts it lacks. */
export function mergeProducts(page: Product, feed: Product | null): Product {
  if (!feed) return page;
  return {
    ...page,
    name: feed.name ?? page.name,
    handle: feed.handle ?? page.handle,
    productId: feed.productId ?? page.productId,
    image: feed.image ?? page.image,
    currency: page.currency ?? feed.currency,
    variants: feed.variants.length ? feed.variants : page.variants,
    available: feed.available ?? page.available,
  };
}
