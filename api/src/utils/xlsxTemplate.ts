import * as XLSX from './xlsxAdapter';
import type { SheetValidation, DefinedName } from './xlsxAdapter';

export interface TwoSheetTemplate {
  filename: string;
  buffer: Buffer;
  mimeType: string;
}

export interface ColumnNote {
  header: string;
  required?: boolean;
  note: string;
}

/** Spreadsheet column letter for a zero-based index (0 → A, 26 → AA). */
function colLetter(index: number): string {
  let s = '';
  let n = index;
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

function uniqueNonEmpty(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const s = String(v ?? '').trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

const PROGRAMME_SHEET = 'Programme IDs';
// Validation is applied to a generous row range so it keeps working as the
// uploader pastes more rows than the sample provides.
const VALIDATION_LAST_ROW = 5000;

export interface ProgrammeReference {
  programmeId: number | string;
  /** Programme code, falling back to the programme name when no code is set. */
  programmeCode: string;
  programmeName: string;
  departmentCode: string;
  departmentName: string;
  collegeCode: string;
  collegeName: string;
  /** Comma-joined list of level labels (e.g. "100 Level, 200 Level"). */
  levels: string;
}

export interface StudentTemplateParams {
  title: string;
  guideRows: string[][];
  guideNotes: ColumnNote[];
  templateHeader: string[];
  templateSamples: (string | number)[][];
  templateColWidths: number[];
  programmes: ProgrammeReference[];
  sessionLabels: string[];
  categoryNames: string[];
}

/**
 * Professional 3-sheet student bulk-import workbook:
 *   1. Guide        — step-by-step instructions + full column reference.
 *   2. Template     — the exact sheet to fill in, with in-cell dropdowns.
 *   3. Programme IDs — live programme → department → college mapping (with the
 *                       numeric ids), plus deduped college/department code
 *                       reference lists used by the dropdowns.
 */
export async function buildStudentImportWorkbook(params: StudentTemplateParams): Promise<TwoSheetTemplate> {
  const {
    title,
    guideRows,
    guideNotes,
    templateHeader,
    templateSamples,
    templateColWidths,
    programmes,
    sessionLabels,
    categoryNames,
  } = params;

  const wb = XLSX.utils.book_new();
  const generated = `Generated: ${new Date().toISOString().slice(0, 19)}Z UTC`;

  // ---------------------------------------------------------------------------
  // Sheet 1 — Guide
  // ---------------------------------------------------------------------------
  const guideData: (string | number | null)[][] = [];
  guideData.push([title]);
  guideData.push([]);
  guideData.push([generated]);
  guideData.push([]);
  for (const row of guideRows) guideData.push([...row]);
  if (guideNotes.length > 0) {
    guideData.push([]);
    guideData.push(['Column Name', 'Required?', 'Format / Notes']);
    for (const cn of guideNotes) {
      guideData.push([cn.header, cn.required ? 'YES — Required' : 'NO — Optional', cn.note]);
    }
  }
  const guideWs = XLSX.utils.aoa_to_sheet(guideData);
  guideWs['!cols'] = [{ wch: 6 }, { wch: 26 }, { wch: 86 }, { wch: 30 }];
  guideWs['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 3 } }];
  XLSX.utils.book_append_sheet(wb, guideWs, 'Guide');

  // ---------------------------------------------------------------------------
  // Sheet 2 — Template (the fill-in sheet)
  // ---------------------------------------------------------------------------
  const templateRows: (string | number | null)[][] = [templateHeader, ...templateSamples];
  const templateWs = XLSX.utils.aoa_to_sheet(templateRows);
  templateWs['!cols'] = templateHeader.map((_, i) => ({ wch: templateColWidths[i] ?? 16 }));
  templateWs['!freeze'] = { xSplit: 0, ySplit: 1 };
  XLSX.utils.book_append_sheet(wb, templateWs, 'Template');

  const validations: SheetValidation[] = [];
  const definedNames: DefinedName[] = [];

  const addListValidation = (header: string, formulae: string[], prompt: string) => {
    const idx = templateHeader.indexOf(header);
    if (idx < 0) return;
    const L = colLetter(idx);
    validations.push({
      range: `${L}2:${L}${VALIDATION_LAST_ROW}`,
      formulae,
      allowBlank: true,
      errorStyle: 'stop',
      errorTitle: `${header} — not recognised`,
      error: `Pick a value from the dropdown. For ${header}, use the "Programme IDs" sheet.`,
      promptTitle: header,
      prompt,
    });
  };

  // ---------------------------------------------------------------------------
  // Sheet 3 — Programme IDs (live mapping + reference lists)
  // ---------------------------------------------------------------------------
  const programmeRows: (string | number | null)[][] = [
    ['Programme ID', 'Programme Code', 'Programme Name', 'Department Code', 'Department Name', 'College Code', 'College Name', 'Levels'],
  ];
  for (const p of programmes) {
    programmeRows.push([
      p.programmeId,
      p.programmeCode,
      p.programmeName,
      p.departmentCode,
      p.departmentName,
      p.collegeCode,
      p.collegeName,
      p.levels,
    ]);
  }

  // Deduped reference lists (columns J / L) so the college/department dropdowns
  // never show duplicates.
  const collegeCodes = uniqueNonEmpty(programmes.map((p) => p.collegeCode));
  const departmentCodes = uniqueNonEmpty(programmes.map((p) => p.departmentCode));
  const maxRefLen = Math.max(collegeCodes.length, departmentCodes.length);
  if (maxRefLen > 0) {
    programmeRows[0].push(null, 'College Codes (reference)', null, 'Department Codes (reference)');
    for (let i = 0; i < maxRefLen; i++) {
      const row = programmeRows[i + 1];
      if (!row) continue;
      row.push(null, collegeCodes[i] ?? null, null, departmentCodes[i] ?? null);
    }
  }

  const progWs = XLSX.utils.aoa_to_sheet(programmeRows);
  progWs['!cols'] = [
    { wch: 12 }, { wch: 18 }, { wch: 34 }, { wch: 18 }, { wch: 30 },
    { wch: 14 }, { wch: 30 }, { wch: 24 }, { wch: 3 }, { wch: 22 }, { wch: 3 }, { wch: 24 },
  ];
  progWs['!freeze'] = { xSplit: 0, ySplit: 1 };
  XLSX.utils.book_append_sheet(wb, progWs, PROGRAMME_SHEET);

  const lastProgrammeRow = programmes.length + 1; // header is row 1

  // programmeCode dropdown → named range over the Programme Code column (B).
  if (programmes.length > 0) {
    definedNames.push({
      name: 'ProgrammeCodes',
      ranges: [`'${PROGRAMME_SHEET}'!$B$2:$B$${lastProgrammeRow}`],
    });
    addListValidation('programmeCode', ['ProgrammeCodes'], 'Pick a programme from the "Programme IDs" sheet.');
  }
  if (collegeCodes.length > 0) {
    definedNames.push({
      name: 'CollegeCodes',
      ranges: [`'${PROGRAMME_SHEET}'!$J$2:$J$${collegeCodes.length + 1}`],
    });
    addListValidation('collegeCode', ['CollegeCodes'], 'Optional — auto-populated from the programme.');
  }
  if (departmentCodes.length > 0) {
    definedNames.push({
      name: 'DepartmentCodes',
      ranges: [`'${PROGRAMME_SHEET}'!$L$2:$L$${departmentCodes.length + 1}`],
    });
    addListValidation('departmentCode', ['DepartmentCodes'], 'Optional — auto-populated from the programme.');
  }

  // Inline literal lists are only valid when no entry contains a comma or a
  // quote, and when the whole literal stays within Excel's 255-char limit.
  const safeLiteral = (values: string[]): string => {
    if (values.length === 0) return '';
    if (values.some((v) => v.includes(',') || v.includes('"'))) return '';
    const lit = `"${values.join(',')}"`;
    return lit.length <= 255 ? lit : '';
  };
  const sessionsLiteral = safeLiteral(sessionLabels);
  if (sessionsLiteral) {
    addListValidation('academicSession', [sessionsLiteral], 'Pick the academic session.');
  }
  const categoriesLiteral = safeLiteral(categoryNames);
  if (categoriesLiteral) {
    addListValidation('studentType', [categoriesLiteral], 'Pick the student category (managed under Students → Categories).');
  }

  templateWs['!validations'] = validations;
  wb.__definedNames = definedNames;

  const buffer = (await XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })) as Buffer;

  return {
    filename: 'students-import-template.xlsx',
    buffer,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
}

export async function buildTwoSheetWorkbook(params: {
  title: string;
  instructionRows: string[][];
  templateHeader: string[];
  templateSamples: string[][];
  colWidths: number[];
  columnNotes?: ColumnNote[];
}): Promise<TwoSheetTemplate> {
  const { title, instructionRows, templateHeader, templateSamples, colWidths, columnNotes } = params;

  const wb = XLSX.utils.book_new();
  const generated = `Generated: ${new Date().toISOString().slice(0, 19)}Z UTC`;

  const instructionWsData: (string | number | boolean | null)[][] = [];
  instructionWsData.push([title]);
  instructionWsData.push([]);
  instructionWsData.push([generated]);
  instructionWsData.push([]);

  for (const row of instructionRows) {
    instructionWsData.push([...row]);
  }

  if (columnNotes && columnNotes.length > 0) {
    instructionWsData.push([]);
    instructionWsData.push([]);
    instructionWsData.push(['Column Name', 'Required?', 'Format / Notes']);
    for (const cn of columnNotes) {
      instructionWsData.push([
        cn.header,
        cn.required ? 'YES — Required' : 'NO — Optional',
        cn.note,
      ]);
    }
  }

  const instructionWs = XLSX.utils.aoa_to_sheet(instructionWsData);
  instructionWs['!cols'] = colWidths.map((w) => ({ wch: w }));
  instructionWs['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: Math.max(colWidths.length - 1, 25) } },
  ];

  XLSX.utils.book_append_sheet(wb, instructionWs, 'Instructions');

  const templateWsData: (string | number | boolean | null)[][] = [];
  templateWsData.push([...templateHeader]);
  for (const sample of templateSamples) {
    templateWsData.push([...sample]);
  }

  const templateWs = XLSX.utils.aoa_to_sheet(templateWsData);
  templateWs['!cols'] = colWidths.map((w) => ({ wch: w }));
  templateWs['!freeze'] = { xSplit: 0, ySplit: 1 };

  XLSX.utils.book_append_sheet(wb, templateWs, 'Template');

  const buffer = (await XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })) as Buffer;

  return {
    filename: 'template.xlsx',
    buffer,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
}
