import type { CartItem, CheckoutLink, Platform } from './types.js';

export interface CheckoutLinkOptions {
  /** Shopify only: skip the cart page and open checkout directly. Default false. */
  readonly straightToCheckout?: boolean;
  /** Shopify only: a discount code the store published for this release. */
  readonly discountCode?: string;
}

function validItems(items: readonly CartItem[]): CartItem[] {
  const out = items.filter((i) => /^[A-Za-z0-9_-]{1,64}$/.test(i.variantId) && Number.isInteger(i.quantity) && i.quantity >= 1 && i.quantity <= 99);
  if (out.length !== items.length) throw new Error('Cart items need an id of letters/digits and a whole quantity from 1 to 99.');
  return out;
}

/**
 * A link that opens the store with the chosen items already in the cart, using
 * each platform's documented public URL format. It never submits an order: the
 * person opens it and checks out themselves.
 *
 * - Shopify cart permalink: `/cart/<variant>:<qty>[,…]` (`storefront=true` lands on the cart).
 * - WooCommerce: `/?add-to-cart=<id>&quantity=<n>` (one item).
 * - BigCommerce: `/cart.php?action=add&product_id=<id>&qty=<n>` (one item).
 *
 * Returns null for platforms without a public add-to-cart URL; the product page is the fallback.
 */
export function buildCheckoutLink(
  platform: Platform,
  pageUrl: string,
  items: readonly CartItem[],
  options: CheckoutLinkOptions = {},
): CheckoutLink | null {
  const origin = new URL(pageUrl).origin;
  if (!/^https?:$/.test(new URL(pageUrl).protocol)) return null;
  const list = validItems(items);
  if (list.length === 0) return null;

  if (platform === 'shopify') {
    const url = new URL(`${origin}/cart/${list.map((i) => `${i.variantId}:${i.quantity}`).join(',')}`);
    if (!options.straightToCheckout) url.searchParams.set('storefront', 'true');
    if (options.discountCode) url.searchParams.set('discount', options.discountCode);
    return {
      url: url.toString(),
      lands: options.straightToCheckout ? 'checkout' : 'cart',
      platform,
      note: options.straightToCheckout
        ? 'Shopify cart permalink: opens checkout with these items.'
        : 'Shopify cart permalink: opens the cart with these items.',
    };
  }
  if (platform === 'woocommerce' && list.length === 1) {
    const url = new URL(`${origin}/`);
    url.searchParams.set('add-to-cart', list[0]!.variantId);
    url.searchParams.set('quantity', String(list[0]!.quantity));
    return { url: url.toString(), lands: 'cart', platform, note: 'WooCommerce add-to-cart link.' };
  }
  if (platform === 'bigcommerce' && list.length === 1) {
    const url = new URL(`${origin}/cart.php`);
    url.searchParams.set('action', 'add');
    url.searchParams.set('product_id', list[0]!.variantId);
    url.searchParams.set('qty', String(list[0]!.quantity));
    return { url: url.toString(), lands: 'cart', platform, note: 'BigCommerce add-to-cart link.' };
  }
  return null;
}

/** The product page itself, as the fallback when a platform has no cart link. */
export function productPageLink(platform: Platform, pageUrl: string): CheckoutLink {
  return { url: pageUrl, lands: 'product', platform, note: 'No public cart link for this store; opens the product page.' };
}
