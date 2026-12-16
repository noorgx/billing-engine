// Copies the operations this app calls, and every schema they reference, out of Stripe's official OpenAPI spec
// (github.com/stripe/openapi, MIT) into contracts/stripe/subset.json. The engine's Stripe calls and the
// simulator's answers are validated against it (tests/stripe-contract.test.ts). Usage: node scripts/extract-stripe-contract.mjs <spec.json> <commit>
import fs from "node:fs";

const [specPath, commit] = process.argv.slice(2);
const spec = JSON.parse(fs.readFileSync(specPath, "utf8"));
const ops = {
	"/v1/customers": ["post"],
	"/v1/payment_methods/{payment_method}/attach": ["post"],
	"/v1/payment_intents": ["post"],
};

const schemas = {};
function walk(node) {
	if (Array.isArray(node)) return node.forEach(walk);
	if (!node || typeof node !== "object") return;
	if (typeof node.$ref === "string") {
		const name = node.$ref.replace("#/components/schemas/", "");
		if (!schemas[name]) {
			schemas[name] = spec.components.schemas[name];
			walk(schemas[name]);
		}
	}
	Object.values(node).forEach(walk);
}

const paths = {};
for (const [p, methods] of Object.entries(ops)) {
	if (!spec.paths[p]) throw new Error(`missing path ${p}`);
	paths[p] = Object.fromEntries(methods.map((m) => [m, spec.paths[p][m]]));
	walk(paths[p]);
}
const out = {
	source: "https://github.com/stripe/openapi",
	commit,
	file: "latest/openapi.spec3.sdk.json",
	version: spec.info.version,
	paths,
	components: { schemas },
};
fs.writeFileSync("contracts/stripe/subset.json", JSON.stringify(out));
console.log(
	`${Object.keys(paths).length} paths, ${Object.keys(schemas).length} schemas, version ${spec.info.version}`,
);

// Templates for the simulator: every required field of each object the app receives, with a value valid for the
// schema (null where nullable). The simulator lays its real values over these, so responses carry Stripe's full shape.
const resolve = (s) =>
	s?.$ref
		? spec.components.schemas[s.$ref.replace("#/components/schemas/", "")]
		: s;
function blank(s, depth = 0) {
	s = resolve(s);
	if (!s || depth > 6) return null;
	if (s.nullable) return null;
	if (s.anyOf || s.oneOf) {
		const alts = (s.anyOf ?? s.oneOf).map(resolve);
		const str = alts.find((a) => a?.type === "string");
		return str ? "" : blank(alts[0], depth + 1);
	}
	if (s.enum) return s.enum[0];
	switch (s.type) {
		case "object":
			return Object.fromEntries(
				(s.required ?? []).map((k) => [k, blank(s.properties?.[k], depth + 1)]),
			);
		case "array":
			return [];
		case "integer":
		case "number":
			return 0;
		case "boolean":
			return false;
		case "string":
			return "";
		default:
			return null;
	}
}
const templates = Object.fromEntries(
	["customer", "payment_method", "payment_method_card", "payment_intent"].map(
		(n) => [n, blank(spec.components.schemas[n])],
	),
);
fs.writeFileSync(
	"sim/stripe-templates.json",
	JSON.stringify(templates, null, 1),
);
console.log(`templates: ${Object.keys(templates).join(", ")}`);
