import ExcelJS from 'exceljs';
import { AppError } from './AppError';
import { MAX_UPLOAD_ROWS, MAX_UPLOAD_COLUMNS } from './security';

type CellValue = ExcelJS.CellValue;
type SheetJsonRow = Record<string, CellValue | number | string | boolean | null | Date>;

export interface SheetValidation {
  /** A1 range the validation applies to, e.g. "F2:F5000" (absolute or relative). */
  range: string;
  /**
   * Excel list source. Either an inline literal list (`'"A,B,C"'`) or a
   * workbook defined-name reference (e.g. `ProgrammeCodes`). Passed straight
   * through to `<formula1>`.
   */
  formulae: string[];
  allowBlank?: boolean;
  /** "stop" blocks invalid entries; "warning"/"information" are advisory. */
  errorStyle?: 'stop' | 'warning' | 'information';
  errorTitle?: string;
  error?: string;
  promptTitle?: string;
  prompt?: string;
}

export interface DefinedName {
  /** Workbook-scoped name, e.g. "ProgrammeCodes". */
  name: string;
  /** One or more locations, e.g. `"'Programme IDs'!$B$2:$B$50"`. */
  ranges: string[];
}

export interface AoASheet {
  [key: string]: any;
  '!cols'?: Array<{ wch: number }>;
  '!merges'?: Array<{ s: { r: number; c: number }; e: { r: number; c: number } }>;
  '!freeze'?: { xSplit?: number; ySplit?: number };
  '!validations'?: SheetValidation[];
  __rows?: CellValue[][];
  __header?: string[];
}

export interface Workbook {
  SheetNames: string[];
  Sheets: Record<string, AoASheet>;
  __definedNames?: DefinedName[];
  __wb?: ExcelJS.Workbook;
}

export const utils = {
  book_new(): Workbook {
    return { SheetNames: [], Sheets: {} };
  },

  aoa_to_sheet(data: (string | number | boolean | null | undefined)[][]): AoASheet {
    return { __rows: data as CellValue[][] };
  },

  book_append_sheet(wb: Workbook, sheet: AoASheet, name: string): void {
    let safeName = name.slice(0, 31);
    let suffix = 1;
    while (wb.SheetNames.includes(safeName)) {
      const base = name.slice(0, 30 - String(suffix).length);
      safeName = `${base}${suffix}`;
      suffix += 1;
    }
    wb.SheetNames.push(safeName);
    wb.Sheets[safeName] = sheet;
  },

  sheet_to_json<T = Record<string, any>>(
    sheet: AoASheet,
    opts?: { defval?: any; raw?: boolean },
  ): T[] {
    const rows = sheet.__rows ?? [];
    if (rows.length === 0) return [] as T[];
    const headers = (rows[0] as any[]).map((h) =>
      h === null || h === undefined ? '' : String(h).trim(),
    );
    const out: T[] = [];
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r] as any[];
      if (!row || row.every((v) => v === null || v === undefined || v === '')) continue;
      const record: Record<string, any> = {};
      for (let c = 0; c < headers.length; c++) {
        const key = headers[c] || `__col_${c}`;
        let val = row[c];
        if (val === undefined || val === null) {
          if (opts && 'defval' in opts) val = opts.defval;
          else val = '';
        }
        if (opts && opts.raw && val instanceof Date) {
          // no-op; keep raw date as-is
        }
        record[key] = val;
      }
      out.push(record as T);
    }
    return out;
  },
};

export async function read(
  input: ArrayBuffer | Buffer | Uint8Array,
  opts?: { type?: 'buffer' | 'file'; cellDates?: boolean },
): Promise<Workbook> {
  const wb = new ExcelJS.Workbook();
  const u8 = input instanceof Uint8Array ? input : new Uint8Array(ArrayBuffer.isView(input) ? input.buffer : (input as any));
  await wb.xlsx.load(u8 as any);
  const out: Workbook = { SheetNames: [], Sheets: {}, __wb: wb };
  wb.eachSheet((ws) => {
    const rows: CellValue[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      // SECURITY: fail CLOSED before materializing an unbounded sheet. This
      // bounds memory against a decompression-bomb / 1,000,000-row workbook.
      if (rows.length > MAX_UPLOAD_ROWS) {
        throw new AppError(
          `This spreadsheet has too many rows. The maximum is ${MAX_UPLOAD_ROWS.toLocaleString()} rows per upload. Split it into smaller files and try again.`,
          413,
        );
      }
      const rowArr: CellValue[] = [];
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        if (colNumber > MAX_UPLOAD_COLUMNS) {
          throw new AppError(
            `This spreadsheet has too many columns. The maximum is ${MAX_UPLOAD_COLUMNS} columns per upload.`,
            413,
          );
        }
        while (rowArr.length < colNumber - 1) rowArr.push(null);
        let value: CellValue = cell.value ?? null;
        if (opts && opts.cellDates && cell.type === ExcelJS.ValueType.Date) {
          value = cell.value as any;
        }
        // Extract rich text to plain string
        if (value && typeof value === 'object' && 'richText' in (value as any)) {
          const rt = (value as any).richText as Array<{ text?: string }>;
          value = rt.map((r) => r.text ?? '').join('') as any;
        }
        if (
          value &&
          typeof value === 'object' &&
          'result' in (value as any) &&
          typeof (value as any).result !== 'undefined'
        ) {
          value = (value as any).result;
        }
        if (
          value &&
          typeof value === 'object' &&
          'text' in (value as any) &&
          'hyperlink' in (value as any)
        ) {
          value = (value as any).text;
        }
        if (
          value &&
          typeof value === 'object' &&
          'formula' in (value as any) &&
          'result' in (value as any)
        ) {
          value = (value as any).result ?? value;
        }
        rowArr.push(value);
      });
      if (rowArr.length > 0) rows.push(rowArr);
    });
    const sheet: AoASheet = { __rows: rows };
    out.SheetNames.push(ws.name);
    out.Sheets[ws.name] = sheet;
  });
  return out;
}

export async function write(
  wbIn: Workbook,
  opts: { type: 'buffer' | 'file'; bookType: 'xlsx' },
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  for (const sheetName of wbIn.SheetNames) {
    const sheet = wbIn.Sheets[sheetName];
    const ws = wb.addWorksheet(sheetName);
    const rows = sheet.__rows ?? [];
    let maxCols = 0;
    for (const r of rows) if (r.length > maxCols) maxCols = r.length;
    if (sheet['!cols']) {
      ws.columns = sheet['!cols'].map((c, i) => ({
        width: c?.wch ?? 15,
        key: String(i),
      }));
    } else if (maxCols > 0) {
      ws.columns = Array.from({ length: maxCols }, (_, i) => ({ width: 15, key: String(i) }));
    }
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      const cells: any[] = [];
      for (let c = 0; c < maxCols; c++) {
        const v = row[c];
        cells.push(v === undefined ? null : v);
      }
      ws.addRow(cells);
    }
    if (sheet['!merges']) {
      for (const merge of sheet['!merges']) {
        ws.mergeCells(merge.s.r + 1, merge.s.c + 1, merge.e.r + 1, merge.e.c + 1);
        const topLeftCell = ws.getCell(merge.s.r + 1, merge.s.c + 1);
        if (merge.s.r === 0) {
          topLeftCell.font = { bold: true, size: 14 };
          topLeftCell.alignment = { vertical: 'middle', wrapText: true };
        }
      }
    }
    if (sheet['!freeze']) {
      const fr = sheet['!freeze'];
      if (fr.xSplit || fr.ySplit) {
        ws.views = [
          {
            state: 'frozen',
            xSplit: fr.xSplit,
            ySplit: fr.ySplit,
          },
        ];
      }
    }
    // Bold first row for Template sheet + first column header of Instructions
    if (rows.length > 0) {
      const headerRow = ws.getRow(1);
      headerRow.font = { bold: true };
      headerRow.height = 24;
    }
    // Data validation (dropdown lists) — emitted as <dataValidations> so Excel
    // and LibreOffice render an in-cell picker bound to the supplied range.
    if (sheet['!validations']) {
      // `dataValidations` is part of ExcelJS' runtime Worksheet API but is not
      // in its TypeScript surface, hence the cast.
      const dataValidations = (ws as any).dataValidations;
      for (const v of sheet['!validations']) {
        dataValidations.add(v.range, {
          type: 'list',
          allowBlank: v.allowBlank ?? true,
          formulae: v.formulae,
          showErrorMessage: true,
          errorStyle: v.errorStyle ?? 'stop',
          errorTitle: v.errorTitle,
          error: v.error,
          showInputMessage: Boolean(v.promptTitle || v.prompt),
          promptTitle: v.promptTitle,
          prompt: v.prompt,
        } as any);
      }
    }
  }
  // Workbook-scoped defined names — required so a data-validation list can
  // reference cells on ANOTHER sheet (Excel forbids a direct cross-sheet list
  // formula, but allows a named range that points there).
  if (wbIn.__definedNames) {
    for (const dn of wbIn.__definedNames) {
      for (const range of dn.ranges) {
        wb.definedNames.add(range, dn.name);
      }
    }
  }
  if (opts.type === 'buffer') {
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
  throw new Error('xlsxAdapter only supports buffer write');
}

export default { read, write, utils };
