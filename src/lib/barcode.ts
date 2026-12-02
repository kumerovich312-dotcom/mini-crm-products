// EAN-13 / EAN-8 / UPC-A bar patterns for printing labels. Pure functions, no dependencies.
// UPC-A (12 digits) is printed as the EAN-13 with a leading 0: the bars are the same.

const L_CODES = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
// R = L with every module inverted; G = R reversed.
const R_CODES = L_CODES.map((code) => [...code].map((bit) => (bit === "1" ? "0" : "1")).join(""));
const G_CODES = R_CODES.map((code) => [...code].reverse().join(""));
// Which of the six left digits use G instead of L; chosen by the first digit of an EAN-13.
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLG", "LGLGLG", "LGLGGL", "LGGLGL"];

const GUARD = "101";
const CENTER = "01010";

export type BarcodePattern = {
  /** "1" = bar, "0" = space, one character per module, without quiet zones. */
  modules: string;
  /** Empty modules required before and after the bars. */
  quietLeft: number;
  quietRight: number;
  /** The digits printed under the bars. */
  text: string;
};

/** Bars for an EAN-13, EAN-8 or UPC-A code with a correct check digit; null for anything else. */
export function barcodePattern(code: string): BarcodePattern | null {
  if (!/^(\d{8}|\d{12}|\d{13})$/.test(code)) return null;
  if (!checkDigitOk(code)) return null;

  if (code.length === 8) {
    const digits = [...code].map(Number);
    const left = digits.slice(0, 4).map((digit) => L_CODES[digit]).join("");
    const right = digits.slice(4).map((digit) => R_CODES[digit]).join("");
    return { modules: GUARD + left + CENTER + right + GUARD, quietLeft: 7, quietRight: 7, text: code };
  }

  const ean = code.length === 12 ? `0${code}` : code;
  const digits = [...ean].map(Number);
  const parity = PARITY[digits[0]];
  const left = digits
    .slice(1, 7)
    .map((digit, index) => (parity[index] === "L" ? L_CODES[digit] : G_CODES[digit]))
    .join("");
  const right = digits.slice(7).map((digit) => R_CODES[digit]).join("");
  return { modules: GUARD + left + CENTER + right + GUARD, quietLeft: 11, quietRight: 7, text: code };
}

/** Bars as [start module, width] runs, counted from the left edge of the quiet zone. */
export function barRuns(pattern: BarcodePattern): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  let start = -1;
  for (let index = 0; index <= pattern.modules.length; index += 1) {
    const isBar = pattern.modules[index] === "1";
    if (isBar && start < 0) start = index;
    if (!isBar && start >= 0) {
      runs.push([pattern.quietLeft + start, index - start]);
      start = -1;
    }
  }
  return runs;
}

function checkDigitOk(code: string): boolean {
  const body = code.slice(0, -1);
  let sum = 0;
  for (let i = 1; i <= body.length; i += 1) {
    sum += Number(body[body.length - i]) * (i % 2 === 1 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10 === Number(code[code.length - 1]);
}
