// A stand-in TallyPrime: answers Export requests like Tally's XML server (port 9000)
import http from "node:http";

export const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const COMPANY = "City Motors Govindpura 2023";

export const books = {
  groups: [
    { name: "Sundry Debtors", parent: "Current Assets", reserved: "Sundry Debtors" },
    { name: "Sales Accounts", parent: "", reserved: "Sales Accounts" },
    { name: "Amar", parent: "Sundry Debtors" },
    { name: "Amar - Sehore", parent: "Amar" }, // a sub-group: still Amar's
    { name: "Faizal", parent: "Sundry Debtors" },
    { name: "Counter Sales", parent: "Sundry Debtors" }, // not a salesman
  ],
  voucherTypes: [
    { name: "Sales", parent: "Sales" },
    { name: "Sales GST", parent: "Sales" },
    { name: "Receipt", parent: "Receipt" },
    { name: "Cash Receipt", parent: "Receipt" },
    { name: "Credit Note", parent: "Credit Note" },
    { name: "Journal", parent: "Journal" },
  ],
  // Tally: negative is debit
  ledgers: [
    { name: "Sharma Auto & Sons", parent: "Amar", closing: -8800 },
    { name: "Sehore Motors", parent: "Amar - Sehore", closing: -5000 },
    { name: "Khan Garage", parent: "Faizal", closing: 0 },
    { name: "Walk-in Customer", parent: "Counter Sales", closing: -999 },
    { name: "Sales @ 18%", parent: "Sales Accounts", closing: 50000 },
    { name: "CGST", parent: "Duties & Taxes", closing: 0 },
    { name: "SGST", parent: "Duties & Taxes", closing: 0 },
    { name: "HDFC Bank", parent: "Bank Accounts", closing: 0 },
    { name: "Discount Allowed", parent: "Indirect Expenses", closing: 0 },
  ],
  vouchers: [
    { id: 1, date: "20261103", type: "Sales GST", no: "GB/101", e: [["Sharma Auto & Sons", -11800], ["Sales @ 18%", 10000], ["CGST", 900], ["SGST", 900]] },
    { id: 2, date: "20261110", type: "Cash Receipt", no: "CR/5", narration: "Cash by Amar", e: [["HDFC Bank", -5000], ["Sharma Auto & Sons", 5000]] },
    { id: 3, date: "20261112", type: "Credit Note", no: "CN/1", e: [["Sales @ 18%", -1000], ["Sharma Auto & Sons", 1000]] },
    { id: 4, date: "20261115", type: "Sales GST", no: "GB/102", cancelled: true, e: [["Sharma Auto & Sons", -99999], ["Sales @ 18%", 99999]] },
    { id: 5, date: "20261201", type: "Journal", no: "J/1", e: [["Discount Allowed", -200], ["Sharma Auto & Sons", 200]] },
    { id: 6, date: "20261020", type: "Sales", no: "GB/90", e: [["Sehore Motors", -5900], ["Sales @ 18%", 5000], ["CGST", 450], ["SGST", 450]] },
    { id: 7, date: "20261105", type: "Receipt", no: "R/7", e: [["HDFC Bank", -3000], ["Khan Garage", 3000]] },
    { id: 8, date: "20261105", type: "Sales", no: "GB/103", e: [["Walk-in Customer", -999], ["Sales @ 18%", 999]] },
  ],
};

function voucherXml(v) {
  const lists = v.e.map(([l, a]) => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${esc(l)}</LEDGERNAME><AMOUNT>${a.toFixed(2)}</AMOUNT><BILLALLOCATIONS.LIST><NAME>x</NAME><AMOUNT>1</AMOUNT></BILLALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST>`).join("");
  return `<VOUCHER REMOTEID="r-${v.id}" VCHTYPE="${esc(v.type)}" ACTION="Create"><DATE TYPE="Date">${v.date}</DATE><VOUCHERTYPENAME>${esc(v.type)}</VOUCHERTYPENAME><VOUCHERNUMBER>${v.no}</VOUCHERNUMBER><NARRATION>${esc(v.narration ?? "")}</NARRATION><ISCANCELLED>${v.cancelled ? "Yes" : "No"}</ISCANCELLED><ISOPTIONAL>No</ISOPTIONAL><MASTERID> ${v.id}</MASTERID>${lists}</VOUCHER>`;
}

export function startTally() {
  const asked = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      asked.push(body);
      const type = /<COLLECTION[^>]*><TYPE>([^<]+)<\/TYPE>/.exec(body)?.[1];
      const company = /<SVCURRENTCOMPANY>([^<]*)</.exec(body)?.[1];
      const wrap = (x) => `<ENVELOPE><BODY><DATA><COLLECTION>${x}</COLLECTION></DATA></BODY></ENVELOPE>`;
      let out;
      if (type === "Company") out = wrap(`<COMPANY NAME="${esc(COMPANY)}"/><COMPANY NAME="Someone Else Ltd"/>`);
      else if (company !== esc(COMPANY)) out = "<ENVELOPE><BODY><DATA><LINEERROR>Could not set SVCurrentCompany</LINEERROR></DATA></BODY></ENVELOPE>";
      else if (type === "Group") out = wrap(books.groups.map((g) => `<GROUP NAME="${esc(g.name)}" RESERVEDNAME="${esc(g.reserved ?? "")}"><PARENT TYPE="String">${esc(g.parent)}</PARENT></GROUP>`).join(""));
      else if (type === "VoucherType") out = wrap(books.voucherTypes.map((v) => `<VOUCHERTYPE NAME="${esc(v.name)}"><PARENT TYPE="String">${esc(v.parent)}</PARENT></VOUCHERTYPE>`).join(""));
      else if (type === "Ledger") out = wrap(books.ledgers.map((l) => `<LEDGER NAME="${esc(l.name)}"><PARENT TYPE="String">${esc(l.parent)}</PARENT><CLOSINGBALANCE TYPE="Amount">${l.closing.toFixed(2)}</CLOSINGBALANCE></LEDGER>`).join(""));
      // every voucher whatever the period asked (the worst case): none may count twice
      else if (type === "Voucher") out = wrap(books.vouchers.map(voucherXml).join(""));
      res.writeHead(200, { "Content-Type": "text/xml" });
      res.end(out ?? "<RESPONSE>Unknown Request</RESPONSE>");
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ port: server.address().port, asked, close: () => server.close() })));
}

