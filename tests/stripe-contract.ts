/**
 * Validates request and response bodies against Stripe's official OpenAPI spec (contracts/stripe/subset.json).
 * Used on both sides: the simulator must answer in Stripe's shapes, and the app must only send parameters Stripe has.
 */
import fs from "node:fs";
import path from "node:path";
import Ajv, { type ErrorObject } from "ajv";
import addFormats from "ajv-formats";

const doc = JSON.parse(
	fs.readFileSync(
		new URL("../contracts/stripe/subset.json", import.meta.url),
		"utf8",
	),
);

// OpenAPI 3.0 "nullable" is not JSON Schema: rewrite it as an explicit null alternative before Ajv sees it.
function nullableToJsonSchema(node: any): void {
	if (Array.isArray(node)) return node.forEach(nullableToJsonSchema);
	if (!node || typeof node !== "object") return;
	Object.values(node).forEach(nullableToJsonSchema);
	if (node.nullable === true) {
		delete node.nullable;
		if (typeof node.type === "string") node.type = [node.type, "null"];
		else if (!node.type) {
			const rest = { ...node };
			for (const k of Object.keys(node)) delete node[k];
			node.anyOf = [rest, { type: "null" }];
		}
		if (Array.isArray(node.enum)) node.enum = [...node.enum, null];
	}
}
nullableToJsonSchema(doc);
const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });
addFormats(ajv);
ajv.addSchema(doc, "stripe");
// Form-encoded v1 bodies arrive as strings ("amount=3000"): Stripe parses them into the schema types, and so does this.
const ajvForm = new Ajv({
	strict: false,
	allErrors: true,
	validateFormats: false,
	coerceTypes: true,
});
ajvForm.addSchema(doc, "stripe");

const ptr = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");
const cache = new Map<string, ReturnType<typeof ajv.compile>>();

function validator(ref: string, form = false) {
	const key = (form ? "form:" : "") + ref;
	let v = cache.get(key);
	if (!v) {
		v = (form ? ajvForm : ajv).compile({ $ref: ref });
		cache.set(key, v);
	}
	return v;
}

export type ContractResult = { ok: boolean; errors: string[] };
const fmt = (e: ErrorObject[] | null | undefined) =>
	(e ?? [])
		.slice(0, 8)
		.map(
			(x) =>
				`${x.instancePath || "/"} ${x.message} ${JSON.stringify(x.params)}`,
		);

export function checkResponse(
	route: string,
	method: string,
	body: unknown,
	status = 200,
): ContractResult {
	const op = doc.paths[route]?.[method];
	if (!op) throw new Error(`no ${method} ${route} in the contract`);
	const ref = `stripe#/paths/${ptr(route)}/${method}/responses/${status}/content/application~1json/schema`;
	const v = validator(ref);
	return { ok: v(body) as boolean, errors: fmt(v.errors) };
}

export function checkRequest(
	route: string,
	method: string,
	body: unknown,
): ContractResult {
	const op = doc.paths[route]?.[method];
	if (!op) throw new Error(`no ${method} ${route} in the contract`);
	const type = Object.keys(op.requestBody?.content ?? {})[0];
	if (!type) return { ok: true, errors: [] };
	const ref = `stripe#/paths/${ptr(route)}/${method}/requestBody/content/${ptr(type)}/schema`;
	const v = validator(ref, type === "application/x-www-form-urlencoded");
	return { ok: v(structuredClone(body)) as boolean, errors: fmt(v.errors) };
}

/** Every parameter name in a request body must exist in Stripe's request schema (catches typos the API would reject). */
export function unknownParams(
	route: string,
	method: string,
	body: Record<string, unknown>,
): string[] {
	const op = doc.paths[route]?.[method];
	const type = Object.keys(op?.requestBody?.content ?? {})[0];
	const schema = type
		? op.requestBody.content[type].schema
		: { properties: {} };
	const resolve = (s: any): any =>
		s?.$ref
			? doc.components.schemas[s.$ref.replace("#/components/schemas/", "")]
			: s;
	const out: string[] = [];
	const visit = (value: unknown, s: any, at: string) => {
		s = resolve(s);
		if (!s || value === null || typeof value !== "object") return;
		const options = [s, ...(s.anyOf ?? []), ...(s.oneOf ?? [])].map(resolve);
		if (Array.isArray(value)) {
			const items = options.find((o) => o?.items)?.items;
			value.forEach((v, i) => visit(v, items, `${at}[${i}]`));
			return;
		}
		const props = Object.assign({}, ...options.map((o) => o?.properties ?? {}));
		const freeForm = options.some((o) => o?.additionalProperties); // metadata and other maps take any key
		for (const [k, v] of Object.entries(value)) {
			if (!(k in props)) {
				if (!freeForm) out.push(`${at}${at ? "." : ""}${k}`);
			} else visit(v, props[k], `${at}${at ? "." : ""}${k}`);
		}
	};
	visit(body, schema, "");
	return out;
}
