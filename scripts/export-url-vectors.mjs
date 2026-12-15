// Exports the authoritative JS vectors as a plain JSON fixture so the backend
// contract tests read exactly the same accepted/rejected values. Run with
// `node scripts/export-url-vectors.mjs` whenever vectors.mjs changes.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
    CONTRACT_NAMES,
    CURRENT_INCONSISTENCIES,
    MAX_LENGTH_SLUG,
    NORMALIZATION,
    TOO_LONG_SLUG,
    contracts,
    replaceUndefinedVectorValue,
} from "../tests/url-contract/vectors.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, "tests", "url-contract", "vectors.json");

const fixture = {
    contractNames: [...CONTRACT_NAMES],
    normalization: NORMALIZATION,
    maxLengthSlug: MAX_LENGTH_SLUG,
    tooLongSlug: TOO_LONG_SLUG,
    contracts,
    currentInconsistencies: CURRENT_INCONSISTENCIES,
};

writeFileSync(
    output,
    `${JSON.stringify(fixture, replaceUndefinedVectorValue, 2)}\n`
);
console.log(`Wrote ${output}`);
