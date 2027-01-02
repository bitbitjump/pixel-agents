#!/usr/bin/env python3
"""把 schedule.json 畫成兩種格式：
  - Excel（config 的 xlsx 路徑）：第一頁甘特圖（週欄、Plan／Actual），第二頁進度表（Start／Done／Progress／狀態點）。
  - schedule.html（資料目錄）：同一張甘特圖＋進度表，給 VS Code 面板顯示。

樣式全部寫在這個檔案裡，不讀任何範本。Excel 最後用 LibreOffice 重存一次（Excel 打開才不會要求修復），
再清掉檔案屬性裡的作者欄位。
用法：python3 render.py [-o 其他路徑.xlsx]
"""
import argparse, html, os, re, shutil, subprocess, tempfile, zipfile, datetime as dt
from pathlib import Path
import openpyxl
from openpyxl.cell.rich_text import CellRichText, TextBlock
from openpyxl.cell.text import InlineFont
from openpyxl.styles import PatternFill, Font, Alignment, Border, Side
from openpyxl.utils import get_column_letter

from common import DATA, config, load_schedule

D = dt.date

# ---- 樣式 ----
THIN, THICK = Side(style='thin', color='000000'), Side(style='thick', color='000000')
BOX = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
GROUP = Border(left=THICK, right=THICK, top=THIN, bottom=THIN)
CENTER = Alignment(horizontal='center', vertical='center')
CENTER_WRAP = Alignment(horizontal='center', vertical='center', wrap_text=True)
LEFT = Alignment(horizontal='left', vertical='center')
VCENTER = Alignment(vertical='center')
CJK = '微軟正黑體'

TRACK_HEADER_FILL = 'C5E0B4'
GANTT_HEADER_FILL = '5B9BD5'
PLAN_FILL, ACTUAL_FILL, OFF_FILL = '5B9BD5', '92D050', 'FFFFFF'
STATUS_FILL = {'Done': '92D050', 'On going': 'FFFF00', 'Wait': 'E7E6E6', 'Pending': 'A6A6A6'}
DOT = {  # 狀態 → (符號, 顏色)
    'Done': ('●', '00B050'), 'On going': ('●', '00B050'), 'Wait': ('○', '000000'),
    'Pending': ('●', '767171'), 'Delay': ('●', 'FFFF00'), 'Need Help': ('●', 'FF0000'),
}
CATEGORY_COLORS = ['F3B3B3', 'F4B183', 'FFD966', '9DC3E6', 'A9D18E', 'C9C9C9']
LEGEND = (('Wait', 'Wait for Start'), ('Done', 'On Schedule'), ('Delay', 'Schedule Delay'),
          ('Pending', 'Pending'), ('Need Help', 'Need Help'))


def fill(rgb):
    return PatternFill('solid', fgColor='FF' + rgb)


def style(cell, font=None, fill_=None, border=None, align=None, fmt=None):
    if font: cell.font = font
    if fill_: cell.fill = fill(fill_)
    if border: cell.border = border
    if align: cell.alignment = align
    if fmt: cell.number_format = fmt


def wk(d):  # 等於 Excel 的 WEEKNUM（週日起算）
    return int(d.strftime('%U')) + 1


def day(iso):
    """YYYY-MM-DD → date；寫壞的日期（「1/5」「下週」）當成沒填，不讓整張圖畫不出來。"""
    try:
        return D.fromisoformat(str(iso)[:10]) if iso else None
    except ValueError:
        return None


def ds(iso):
    d = day(iso)
    return f'{d:%m/%d}(wk{wk(d)})' if d else ''


def category_colors(names, cfg):
    out, i = {}, 0
    for n in names:
        if n in cfg['category_colors']:
            out[n] = cfg['category_colors'][n]
        else:
            out[n] = CATEGORY_COLORS[i % len(CATEGORY_COLORS)]; i += 1
    return out


def weeks_of(items):
    first = min(day(i['start']) for i in items); last = max(day(i['end']) for i in items)
    sd = first - dt.timedelta(days=(first.weekday() + 1) % 7)  # 那週的週日
    out = []
    while sd <= last:
        out.append(sd); sd += dt.timedelta(days=7)
    return out


def month_spans(weeks):
    """[(起始索引, 結束索引, 標籤)]；用週三決定那週屬於哪個月。"""
    spans, i = [], 0
    mid = lambda s: s + dt.timedelta(days=3)
    while i < len(weeks):
        j = i
        while j + 1 < len(weeks) and mid(weeks[j + 1]).month == mid(weeks[i]).month:
            j += 1
        m = mid(weeks[i])
        spans.append((i, j, m.strftime('%b') + (f" '{m:%y}" if m.month in (1, 12) or i == 0 else '')))
        i = j + 1
    return spans


def ordered(rows, *keys):
    """同一組的列排在一起（照第一次出現的順序），新加的列才不會把分組打散。"""
    def key_of(r, n):
        return tuple(r.get(k) or '' for k in keys[:n + 1])
    orders = [list(dict.fromkeys(key_of(r, n) for r in rows)) for n in range(len(keys))]
    return sorted(rows, key=lambda r: tuple(orders[n].index(key_of(r, n)) for n in range(len(keys))))


def actual_range(it, today):
    a_s = day(it.get('actual_start'))
    return a_s, (day(it.get('actual_end')) or (today if a_s else None))


def with_dates(it, today):
    """缺預計開始／結束日的項目（手改或模型漏填）補成一週內的條，不讓整張圖畫不出來。"""
    s, e = day(it.get('start')), day(it.get('end'))
    s = s or e or day(it.get('actual_start')) or today
    e = max(e or s, s)
    return dict(it, start=s.isoformat(), end=e.isoformat())


def gantt_items(sched, today):
    """甘特圖＝規劃好的項目，再加上每個類別一列「即時需求與修復」。
    進度表裡沒有對到計畫項目（沒有 plan 欄位）的工作，都算即時需求，只在甘特圖上合成一列、標件數。"""
    plan = [with_dates(i, today) for i in sched['plan']]
    if not plan:
        return []
    since = min(day(i['start']) for i in plan)
    names = {c: c for c in dict.fromkeys(i['category'] for i in plan)}
    extra = []
    for c in names:
        rows = [t for t in sched['tracking'] if t.get('project') == c and not t.get('plan')
                and day(t.get('start')) and day(t['start']) >= since]
        if not rows:
            continue
        a = min(day(t['start']) for t in rows)
        b = max([day(t.get('done')) or today for t in rows if t.get('status') == 'Done'] + [a])
        open_ = any(t.get('status') != 'Done' for t in rows)
        extra.append({'category': c, 'item': f'即時需求與修復（{len(rows)} 件，明細見 {today:%m%d} 進度表）',
                      'status': 'On going' if open_ or b >= today - dt.timedelta(days=7) else 'Done',
                      'start': a.isoformat(), 'end': max(b, today).isoformat(),
                      'actual_start': a.isoformat(), 'actual_end': None if open_ else b.isoformat()})
    return plan + extra


def is_this_week(s, today):
    return s <= today < s + dt.timedelta(days=7)


# ---- Excel：甘特圖 ----
def gantt_sheet(wb, items, cfg, owner, today):
    g = wb.create_sheet('計畫表')
    for k, w in zip('ABCDEFG', (4, 14, 7.875, 72, 11.5, 8, 5.375)):
        g.column_dimensions[k].width = w
    weeks = weeks_of(items); col0 = 8
    hdr_font = Font(name='Calibri', size=12)
    for i in range(len(weeks)):
        g.column_dimensions[get_column_letter(col0 + i)].width = 3.5
    for (a, b), v in {('B2', 'D3'): 'Item', ('E2', 'E3'): 'Owner', ('F2', 'G3'): 'Status'}.items():
        for line in g[f'{a}:{b}']:
            for x in line:
                style(x, hdr_font, GANTT_HEADER_FILL, BOX, CENTER)
        g[a].value = v; g.merge_cells(f'{a}:{b}')
    for i, j, label in month_spans(weeks):
        for k in range(i, j + 1):
            style(g.cell(2, col0 + k), hdr_font, GANTT_HEADER_FILL, BOX, CENTER)
        g.cell(2, col0 + i).value = label
        if j > i:
            g.merge_cells(start_row=2, start_column=col0 + i, end_row=2, end_column=col0 + j)
    for k, s in enumerate(weeks):
        now = is_this_week(s, today)
        x = g.cell(3, col0 + k); x.value = wk(s)
        style(x, Font(name='Calibri', size=12, bold=now, color='FFFF0000' if now else 'FF000000'),
              GANTT_HEADER_FILL, BOX, CENTER)

    items = ordered(items, 'category')
    cats = list(dict.fromkeys(it['category'] for it in items))
    colors = category_colors(cats, cfg)
    body, small, cell_font = Font(name='Calibri', size=12), Font(name='Arial', size=8), Font(name='新細明體', size=12)
    r = 4; cat_start, num = {}, {}
    for it in items:
        c = it['category']; num[c] = num.get(c, 0) + 1; cf = colors[c]
        st = it['status'] if it['status'] in STATUS_FILL else 'Wait'
        for rr in (r, r + 1):
            style(g.cell(rr, 2), body, cf, BOX, CENTER_WRAP)
            style(g.cell(rr, 3), body, cf, BOX, CENTER)
            style(g.cell(rr, 4), body, cf, BOX, LEFT)
            style(g.cell(rr, 5), body, cf, BOX, CENTER)
            style(g.cell(rr, 6), Font(name='Arial', size=10), STATUS_FILL[st], BOX, CENTER)
            style(g.cell(rr, 7), small, PLAN_FILL if rr == r else ACTUAL_FILL, BOX, CENTER)
            g.row_dimensions[rr].height = 10.5
        cat_start.setdefault(c, r)
        g.cell(r, 3).value = num[c]; g.cell(r, 4).value = it['item']; g.cell(r, 5).value = owner
        g.cell(r, 6).value = it['status']; g.cell(r, 7).value = 'Plan'; g.cell(r + 1, 7).value = 'Actual'
        for cc in (3, 4, 5, 6):
            g.merge_cells(start_row=r, start_column=cc, end_row=r + 1, end_column=cc)
        s, e = day(it['start']), day(it['end']); a_s, a_e = actual_range(it, today)
        for k, w0 in enumerate(weeks):
            w1 = w0 + dt.timedelta(days=6)
            style(g.cell(r, col0 + k), cell_font, PLAN_FILL if w0 <= e and w1 >= s else OFF_FILL, BOX, VCENTER)
            on = a_s is not None and w0 <= a_e and w1 >= a_s
            style(g.cell(r + 1, col0 + k), cell_font, ACTUAL_FILL if on else OFF_FILL, BOX, VCENTER)
        r += 2
    end = r - 1
    for i, c in enumerate(cats):
        a = cat_start[c]; b = (cat_start[cats[i + 1]] - 1) if i + 1 < len(cats) else end
        g.cell(a, 2).value = cfg['display_names'].get(c, c)
        g.merge_cells(start_row=a, start_column=2, end_row=b, end_column=2)
    nt = g.cell(end + 2, 2, f'Plan＝預計，Actual＝實際進度；紅字週數＝本週（更新至 {today:%Y/%m/%d}）。')
    nt.font = Font(name=CJK, size=10, color='FF808080')
    g.freeze_panes = 'H4'


# ---- Excel：進度表 ----
def legend():
    def f(size, color='000000', name='Microsoft JhengHei Light'):
        return InlineFont(rFont=name, sz=size, color='FF' + color)
    parts = []
    for status, label in LEGEND:
        sym, color = DOT[status]
        parts += [TextBlock(f(18, color, 'Segoe UI Symbol'), sym), TextBlock(f(12), f' {label}      ')]
    return CellRichText(parts)


def tracking_sheet(wb, rows, cfg, today):
    ws = wb.create_sheet(f'{today:%m%d}')
    for k, w in zip('ABCDEFGH', (11.5, 14.875, 58, 14.875, 14.875, 6.875, 7.25, 60)):
        ws.column_dimensions[k].width = w
    head = Font(name='Arial Unicode MS', size=12)
    for c, v in enumerate(['Project', 'Item', 'Details', 'Start', 'Done', 'Progress', None, 'Purpose'], 1):
        style(ws.cell(1, c, v), head, TRACK_HEADER_FILL, BOX, CENTER)
    ws.merge_cells('F1:G1'); ws.row_dimensions[1].height = 17.25
    cjk, mono = Font(name=CJK, size=12), Font(name='Consolas', size=12)
    r = 2; prev = (None, None); runs = {1: [], 2: []}
    for row in ordered(rows, 'project', 'group'):
        proj, grp = row['project'], row.get('group') or ''
        style(ws.cell(r, 1), cjk, None, GROUP, CENTER_WRAP); style(ws.cell(r, 2), cjk, None, GROUP, CENTER_WRAP)
        if proj != prev[0]:
            ws.cell(r, 1).value = cfg['display_names'].get(proj, proj); runs[1].append(r)
        if (proj, grp) != prev:
            ws.cell(r, 2).value = grp or None; runs[2].append(r)
        prev = (proj, grp)
        style(ws.cell(r, 3, row['details']), cjk, None, None, VCENTER)
        style(ws.cell(r, 4, ds(row['start'])), mono, None, BOX, CENTER, '@')
        style(ws.cell(r, 5, ds(row['done'])), mono, None, BOX, CENTER, '@')
        style(ws.cell(r, 6, row.get('progress') or 0), mono, None, BOX, CENTER, '0%')
        sym, color = DOT.get(row['status'], DOT['Wait'])
        style(ws.cell(r, 7, sym), Font(name='Segoe UI Symbol', size=12, color='FF' + color), OFF_FILL, BOX, CENTER)
        style(ws.cell(r, 8, row.get('purpose') or None), cjk, None, BOX, CENTER)
        ws.row_dimensions[r].height = 17.25; r += 1
    last = r - 1
    for col, starts in runs.items():
        for i, s in enumerate(starts):
            e = (starts[i + 1] - 1) if i + 1 < len(starts) else last
            if e > s:
                ws.merge_cells(start_row=s, start_column=col, end_row=e, end_column=col)
    lg = ws.cell(last + 1, 1); lg.value = legend()
    style(lg, None, None, BOX, Alignment(horizontal='right', vertical='center'))
    ws.merge_cells(start_row=last + 1, start_column=1, end_row=last + 1, end_column=8)
    ws.row_dimensions[last + 1].height = 24
    n = ws.cell(last + 2, 1, f'更新至 {today:%Y/%m/%d}（wk{wk(today)}）。Progress 為概估。')
    n.font = Font(name=CJK, size=10, color='FF808080')
    ws.freeze_panes = 'A2'


def strip_author(path):
    """LibreOffice 重存會寫入作者；清掉檔案屬性裡的作者、公司欄位。"""
    tmp = path.with_name(path.name + '.tmp')
    with zipfile.ZipFile(path) as zin, zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename in ('docProps/core.xml', 'docProps/app.xml'):
                text = re.sub(r'<(dc:creator|cp:lastModifiedBy|Company|Manager)>[^<]*</\1>', '', data.decode('utf-8'))
                data = text.encode('utf-8')
            zout.writestr(item, data)
    tmp.replace(path)


def write_xlsx(sched, cfg, today, out):
    wb = openpyxl.Workbook(); wb.remove(wb.active)
    gantt_sheet(wb, gantt_items(sched, today), cfg, sched.get('owner') or cfg['owner'], today)
    tracking_sheet(wb, sched['tracking'], cfg, today)
    for s in wb.worksheets:
        s.page_setup.orientation = 'landscape'; s.sheet_properties.pageSetUpPr.fitToPage = True
        s.page_setup.fitToHeight = 0
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        raw = Path(tmp) / 'raw' / out.name; raw.parent.mkdir()
        wb.save(raw)
        subprocess.run(['soffice', '--headless', '--convert-to', 'xlsx:Calc MS Excel 2007 XML', '--outdir', tmp, str(raw)],
                       capture_output=True, timeout=180, env=dict(os.environ, HOME=tmp))
        fixed = Path(tmp) / out.name
        shutil.copy(fixed if fixed.exists() else raw, out)
    strip_author(out)


# ---- HTML ----
CSS = """
body{font-family:'Microsoft JhengHei','Noto Sans CJK TC',sans-serif;font-size:12px;margin:12px;color:#000;background:#fff}
h2{font-size:15px;margin:18px 0 6px}
table{border-collapse:collapse}
td,th{border:1px solid #000;padding:0 4px;white-space:nowrap}
.g th{background:#5B9BD5;font-weight:normal}
.g td.w{width:14px;min-width:14px;padding:0}
.g td.p{background:#5B9BD5}.g td.a{background:#92D050}
.g th.now{color:#f00;font-weight:bold}
.g td.pa{font-size:9px;text-align:center}
.t th{background:#C5E0B4;font-weight:normal}
.t td.c{text-align:center}.t td.m{font-family:Consolas,monospace;text-align:center}
.note{color:#808080;font-size:11px;margin-top:4px}
.wrap{overflow-x:auto}
"""


def write_html(sched, cfg, today, out):
    e = html.escape
    items = ordered(gantt_items(sched, today), 'category')
    weeks = weeks_of(items) if items else []
    cats = list(dict.fromkeys(it['category'] for it in items))
    colors = category_colors(cats, cfg)
    owner = sched.get('owner') or cfg['owner']
    name_of = lambda c: e(cfg['display_names'].get(c, c)).replace('\n', '<br>')
    h = [f'<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><title>排程</title><style>{CSS}</style></head><body>',
         '<h2>計畫表</h2><div class="wrap"><table class="g"><tr><th rowspan="2" colspan="3">Item</th>'
         '<th rowspan="2">Owner</th><th rowspan="2" colspan="2">Status</th>']
    h += [f'<th colspan="{j - i + 1}">{e(label)}</th>' for i, j, label in month_spans(weeks)]
    h.append('</tr><tr>')
    h += [f'<th class="{"now" if is_this_week(s, today) else ""}">{wk(s)}</th>' for s in weeks]
    h.append('</tr>')
    count = {c: sum(1 for it in items if it['category'] == c) for c in cats}
    seen, num = set(), {}
    for it in items:
        c = it['category']; num[c] = num.get(c, 0) + 1; bg = colors[c]
        st = it['status'] if it['status'] in STATUS_FILL else 'Wait'
        s, en = day(it['start']), day(it['end']); a_s, a_e = actual_range(it, today)
        h.append('<tr>')
        if c not in seen:
            seen.add(c)
            h.append(f'<td rowspan="{count[c] * 2}" style="background:#{bg};text-align:center;white-space:normal">{name_of(c)}</td>')
        h.append(f'<td rowspan="2" style="background:#{bg};text-align:center">{num[c]}</td>'
                 f'<td rowspan="2" style="background:#{bg}">{e(it["item"])}</td>'
                 f'<td rowspan="2" style="background:#{bg};text-align:center">{e(owner)}</td>'
                 f'<td rowspan="2" style="background:#{STATUS_FILL[st]};text-align:center">{e(it["status"])}</td>'
                 '<td class="pa" style="background:#5B9BD5">Plan</td>')
        for w0 in weeks:
            on = w0 <= en and w0 + dt.timedelta(days=6) >= s
            h.append(f'<td class="w{" p" if on else ""}"></td>')
        h.append('</tr><tr><td class="pa" style="background:#92D050">Actual</td>')
        for w0 in weeks:
            on = a_s is not None and w0 <= a_e and w0 + dt.timedelta(days=6) >= a_s
            h.append(f'<td class="w{" a" if on else ""}"></td>')
        h.append('</tr>')
    h.append(f'</table></div><div class="note">Plan＝預計，Actual＝實際進度；紅字週數＝本週（更新至 {today:%Y/%m/%d}）。</div>')

    h.append('<h2>進度表</h2><div class="wrap"><table class="t"><tr><th>Project</th><th>Item</th><th>Details</th>'
             '<th>Start</th><th>Done</th><th colspan="2">Progress</th><th>Purpose</th></tr>')
    rows = ordered(sched['tracking'], 'project', 'group')
    pcount, gcount = {}, {}
    for r in rows:
        pcount[r['project']] = pcount.get(r['project'], 0) + 1
        k = (r['project'], r.get('group') or ''); gcount[k] = gcount.get(k, 0) + 1
    seen_p, seen_g = set(), set()
    for r in rows:
        p, g = r['project'], (r['project'], r.get('group') or '')
        h.append('<tr>')
        if p not in seen_p:
            seen_p.add(p); h.append(f'<td rowspan="{pcount[p]}" class="c">{name_of(p)}</td>')
        if g not in seen_g:
            seen_g.add(g); h.append(f'<td rowspan="{gcount[g]}" class="c">{e(g[1])}</td>')
        sym, color = DOT.get(r['status'], DOT['Wait'])
        h.append(f'<td>{e(r["details"])}</td><td class="m">{ds(r["start"])}</td><td class="m">{ds(r["done"])}</td>'
                 f'<td class="m">{round((r.get("progress") or 0) * 100)}%</td>'
                 f'<td class="c" style="color:#{color}">{sym}</td><td class="c">{e(r.get("purpose") or "")}</td></tr>')
    legend_html = '　'.join(f'<span style="color:#{DOT[s][1]}">{DOT[s][0]}</span> {lbl}' for s, lbl in LEGEND)
    h.append(f'<tr><td colspan="8" style="text-align:right">{legend_html}</td></tr></table></div>'
             f'<div class="note">更新至 {today:%Y/%m/%d}（wk{wk(today)}）。Progress 為概估。</div></body></html>')
    tmp = out.with_name(out.name + '.tmp')
    tmp.write_text(''.join(h), encoding='utf-8'); tmp.replace(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('-o', '--out', help='xlsx 輸出路徑，預設用 config 的 xlsx')
    a = ap.parse_args()
    cfg = config(); sched = load_schedule()
    if not sched['plan'] and not sched['tracking']:
        print('schedule.json 是空的，沒有東西可畫'); return
    today = D.fromisoformat(sched['updated'])
    out = Path(a.out or cfg['xlsx'] or DATA / 'schedule.xlsx').expanduser()
    write_xlsx(sched, cfg, today, out)
    DATA.mkdir(parents=True, exist_ok=True)
    write_html(sched, cfg, today, DATA / 'schedule.html')
    print(out); print(DATA / 'schedule.html')


if __name__ == '__main__':
    main()
