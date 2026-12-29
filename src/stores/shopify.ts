/**
 * Módulo da plataforma Shopify. A checagem não lê o HTML: busca o JSON público
 * que a própria loja usa, `/products/<handle>.js` (~10 KB contra ~300 KB da
 * página). Nele:
 *
 * - `options`: nome e valores de cada opção ("Tamanho", "Size", "NUMERAÇÃO"...);
 * - `variants`: uma por combinação de opções (`option1` a `option3`), com
 *   `available`, `price` e `compare_at_price` já em centavos;
 * - `featured_image`: a foto, com link sem protocolo (`//cdn.shopify.com/...`).
 *
 * A Shopify não mostra a quantidade em estoque, então o tamanho fica sem
 * `stock`: o alerta de estoque baixo não vale nessas lojas. Pix também não
 * aparece no JSON.
 *
 * A loja pode cobrar na moeda do país de quem visita, e o robô sai dos Estados
 * Unidos. O JSON não diz a moeda, só o HTML (`Shopify.currency`). O HTML é lido
 * no /add, também para reconhecer a plataforma, e quando o preço dá um salto.
 *
 * Peça sem opção de tamanho vem com uma variante só ("Default Title") e vira
 * tamanho único.
 * Produto com mais de um valor numa opção que não é o tamanho dá ParseError,
 * como nos outros módulos.
 */
import { SHOPIFY_BLOCK_WAIT_MS, SHOPIFY_CHECK_INTERVAL_MS, SHOPIFY_SOLD_OUT_INTERVAL_MS } from '../config';
import { ONE_SIZE_LABEL, isSizeOption } from '../lib/size-label';
import { pathProductKey } from '../lib/url';
import { ParseError, type FetchedPage, type ProductSnapshot, type SizeState, type StoreAdapter } from './types';

interface Variant {
	id: number;
	options: Array<string | null>;
	available: boolean;
	priceCents: number;
	listPriceCents?: number;
}

function invalid(path: string, expected: string): never {
	throw new Error(`${path}: esperava ${expected}`);
}

function asRecord(value: unknown, path: string): Record<string, unknown> {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(path, 'objeto');
	return value as Record<string, unknown>;
}

function toVariant(raw: unknown, i: number): Variant {
	const v = asRecord(raw, `variants[${i}]`);
	if (!Number.isInteger(v.id)) invalid(`variants[${i}].id`, 'inteiro');
	if (typeof v.available !== 'boolean') invalid(`variants[${i}].available`, 'booleano');
	if (!Number.isInteger(v.price) || (v.price as number) <= 0) invalid(`variants[${i}].price`, 'preço positivo em centavos');
	const option = (key: string) => (typeof v[key] === 'string' ? (v[key] as string) : null);
	const variant: Variant = {
		id: v.id as number,
		options: [option('option1'), option('option2'), option('option3')],
		available: v.available,
		priceCents: v.price as number,
	};
	if (Number.isInteger(v.compare_at_price) && (v.compare_at_price as number) > variant.priceCents) {
		variant.listPriceCents = v.compare_at_price as number;
	}
	return variant;
}

interface Product {
	title: string;
	optionNames: string[];
	variants: Variant[];
	imageUrl?: string;
}

function toProduct(raw: unknown): Product {
	const p = asRecord(raw, 'produto');
	if (typeof p.title !== 'string' || p.title.trim() === '') invalid('title', 'texto não vazio');
	if (!Array.isArray(p.options)) invalid('options', 'lista');
	const optionNames = p.options.map((o, i) => {
		const name = asRecord(o, `options[${i}]`).name;
		if (typeof name !== 'string') invalid(`options[${i}].name`, 'texto');
		return name;
	});
	if (!Array.isArray(p.variants) || p.variants.length === 0) invalid('variants', 'lista com pelo menos uma variante');
	const product: Product = { title: p.title.trim(), optionNames, variants: p.variants.map(toVariant) };
	if (typeof p.featured_image === 'string' && p.featured_image !== '') {
		product.imageUrl = p.featured_image.startsWith('//') ? `https:${p.featured_image}` : p.featured_image;
	}
	return product;
}

function buildSizes({ optionNames, variants }: Product): SizeState[] {
	const sizeIndex = optionNames.findIndex(isSizeOption);
	if (sizeIndex < 0 && variants.length === 1) {
		const [{ id, available }] = variants;
		return [{ label: ONE_SIZE_LABEL, available, variantId: String(id) }];
	}
	if (sizeIndex < 0) throw new ParseError('tamanhos', 'opção de tamanho não encontrada');

	for (let i = 0; i < optionNames.length; i++) {
		if (i === sizeIndex) continue;
		const values = new Set(variants.map((v) => v.options[i]));
		if (values.size > 1) {
			const name = optionNames[i];
			throw new ParseError(
				name.toLowerCase(),
				`produto com ${values.size} opções de ${name}; o módulo ainda não separa o estoque por elas`,
			);
		}
	}

	const pricesVary = new Set(variants.map((v) => `${v.priceCents}/${v.listPriceCents}`)).size > 1;
	return variants.map((v) => {
		const label = v.options[sizeIndex];
		if (label === null) throw new ParseError('tamanhos', `variante ${v.id} sem tamanho`);
		const size: SizeState = { label, available: v.available, variantId: String(v.id) };
		if (pricesVary) {
			size.priceCents = v.priceCents;
			if (v.listPriceCents !== undefined) size.listPriceCents = v.listPriceCents;
		}
		return size;
	});
}

export function parseShopify(body: string): ProductSnapshot {
	let raw: unknown;
	try {
		raw = JSON.parse(body);
	} catch (e) {
		throw new ParseError('produto', `JSON inválido (${(e as Error).message})`);
	}
	let product: Product;
	try {
		product = toProduct(raw);
	} catch (e) {
		throw new ParseError('produto', `formato inesperado (${(e as Error).message})`);
	}
	const sizes = buildSizes(product);

	// Preços do produto: os da variante mais barata, entre as que dá para comprar quando houver.
	const pool = product.variants.some((v) => v.available) ? product.variants.filter((v) => v.available) : product.variants;
	const cheapest = pool.reduce((a, b) => (b.priceCents < a.priceCents ? b : a));
	const snapshot: ProductSnapshot = { title: product.title, priceCents: cheapest.priceCents, sizes };
	if (cheapest.listPriceCents !== undefined) snapshot.listPriceCents = cheapest.listPriceCents;
	if (product.imageUrl) snapshot.imageUrl = product.imageUrl;
	return snapshot;
}

/** O `<handle>` de um link `/products/<handle>`, dentro ou fora de uma coleção; null se o link não tem `/products/`. */
function shopifyHandle(url: URL): string | null {
	const match = /\/products\/([^/]+)/.exec(url.pathname);
	return match && match[1].replace(/\.(js|json)$/, '');
}

/** O endereço do JSON do produto: `/products/<handle>.js` na raiz da loja. Link sem `/products/` fica como está. */
export function shopifyDataUrl(productUrl: string): string {
	const url = new URL(productUrl);
	const handle = shopifyHandle(url);
	return handle === null ? productUrl : `${url.origin}/products/${handle}.js`;
}

/** A moeda que a loja escolheu para este visitante: `Shopify.currency = {"active":"BRL","rate":"1.0"}`. */
function shopifyCurrency(html: string): string | null {
	return /Shopify\.currency\s*=\s*\{[^}]*"active"\s*:\s*"([A-Z]{3})"/.exec(html)?.[1] ?? null;
}

export const shopify: StoreAdapter = {
	id: 'shopify',
	domains: [],
	isProductPage: (body) => body.trimStart().startsWith('{') && body.includes('"variants"'),
	detect: (html) => html.includes('Shopify.shop') && html.includes('cdn.shopify.com'),
	productKey: (productUrl) => shopifyHandle(new URL(productUrl))?.toLowerCase() ?? pathProductKey(productUrl),
	parse: parseShopify,
	dataUrl: shopifyDataUrl,
	priceCurrency: shopifyCurrency,
	// Loja com senha: a Shopify manda tudo para /password.
	detectClosed: (page: FetchedPage) => new URL(page.finalUrl).pathname.replace(/\/$/, '') === '/password',
	soldOutIntervalMs: SHOPIFY_SOLD_OUT_INTERVAL_MS,
	checkIntervalMs: SHOPIFY_CHECK_INTERVAL_MS,
	blockWaitMs: SHOPIFY_BLOCK_WAIT_MS,
};
