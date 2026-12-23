#!/usr/bin/env python3
"""Writes test/fixtures/office/sheets.xlsx: a workbook for the sheet tabs (no libraries; plain zip + XML).
Sheets, in order: Summary (colours, bold, merged title), Hidden (state=hidden), Data (60 rows x 30 columns,
row 5 hidden, column C hidden), Secret (veryHidden), Offset (data from C4, a two-line cell in E4, F2 merged down to row 100,000), Last & <Quotes> (a name to escape).
Run: python3 -I app/test/fixtures/office/make-sheets.py app/test/fixtures/office/sheets.xlsx [rows of Data, default 60]
(test/e2e-office.mjs makes a 3,000-row copy at run time for the rows that come as you scroll)"""
import sys, zipfile
from xml.sax.saxutils import escape

def col(n):
    s = ''
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s

def cell(ref, v, s=0):
    st = f' s="{s}"' if s else ''
    if isinstance(v, (int, float)):
        return f'<c r="{ref}"{st}><v>{v}</v></c>'
    return f'<c r="{ref}"{st} t="inlineStr"><is><t>{escape(v)}</t></is></c>'

def sheet(rows, merges=(), hidden_rows=(), hidden_cols=(), extra=''):
    out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
           '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">', extra]
    if hidden_cols:
        out.append('<cols>' + ''.join(f'<col min="{c}" max="{c}" width="9" hidden="1" customWidth="1"/>' for c in hidden_cols) + '</cols>')
    out.append('<sheetData>')
    for r, cells in rows:
        hid = ' hidden="1"' if r in hidden_rows else ''
        out.append(f'<row r="{r}"{hid}>' + ''.join(cell(f'{col(c)}{r}', v, s) for c, v, s in cells) + '</row>')
    out.append('</sheetData>')
    if merges:
        out.append(f'<mergeCells count="{len(merges)}">' + ''.join(f'<mergeCell ref="{m}"/>' for m in merges) + '</mergeCells>')
    out.append('</worksheet>')
    return ''.join(out)

summary = sheet([
    (1, [(1, 'Quarterly summary', 1)]),
    (2, [(1, 'Region', 2), (2, 'Q1', 2), (3, 'Q2', 2), (4, 'Total', 2)]),
    (3, [(1, 'North', 0), (2, 120, 0), (3, 140, 0), (4, 260, 3)]),
    (4, [(1, 'South', 0), (2, 90, 0), (3, 110, 0), (4, 200, 3)]),
    (5, [(1, '<script>alert(1)</script>', 0), (2, 1, 0)]),
], merges=['A1:D1'])
hidden = sheet([(1, [(1, 'hidden sheet text', 0)])])
data_rows = [(1, [(c, f'Col {col(c)}', 2) for c in range(1, 31)])]
for r in range(2, (int(sys.argv[2]) if len(sys.argv) > 2 else 60) + 1):
    data_rows.append((r, [(c, r * 100 + c, 0) for c in range(1, 31)]))
data = sheet(data_rows, hidden_rows=(5,), hidden_cols=(3,),
             extra='<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>')
secret = sheet([(1, [(1, 'very hidden text', 0)])])
offset = sheet([(2, [(6, 'tall', 0)]), (4, [(3, 'starts at C4', 1), (5, 'two\nlines', 0)]), (5, [(3, 1, 0), (4, 2, 0)])], merges=['F2:F100000'])
last = sheet([(1, [(1, 'last sheet', 0)])])

sheets = [('Summary', summary, None), ('Hidden', hidden, 'hidden'), ('Data', data, None),
          ('Secret', secret, 'veryHidden'), ('Offset', offset, None), ('Last & <Quotes>', last, None)]

styles = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><color rgb="FF1F3864"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF4472C4"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/></patternFill></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="4"><xf/><xf fontId="1" applyFont="1"><alignment horizontal="center"/></xf><xf fontId="2" fillId="2" applyFont="1" applyFill="1"/><xf fillId="3" applyFill="1"/></cellXfs>
</styleSheet>'''

ct = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
      '<Default Extension="xml" ContentType="application/xml"/>',
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>']
ct += [f'<Override PartName="/xl/worksheets/sheet{i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' for i in range(len(sheets))]
ct.append('</Types>')
wb = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>']
for i, (name, _, state) in enumerate(sheets):
    st = f' state="{state}"' if state else ''
    wb.append(f'<sheet name="{escape(name, {chr(34): "&quot;"})}" sheetId="{i+1}"{st} r:id="rId{i+1}"/>')
wb.append('</sheets></workbook>')
rels = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">']
rels += [f'<Relationship Id="rId{i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{i+1}.xml"/>' for i in range(len(sheets))]
rels.append(f'<Relationship Id="rId{len(sheets)+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>')

with zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED) as z:
    for name, data_ in [('[Content_Types].xml', ''.join(ct)),
                        ('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
                        ('xl/workbook.xml', ''.join(wb)), ('xl/_rels/workbook.xml.rels', ''.join(rels)), ('xl/styles.xml', styles)]:
        z.writestr(zipfile.ZipInfo(name, (2026, 12, 23, 0, 0, 0)), data_)
    for i, (_, x, _) in enumerate(sheets):
        z.writestr(zipfile.ZipInfo(f'xl/worksheets/sheet{i+1}.xml', (2026, 12, 23, 0, 0, 0)), x)
