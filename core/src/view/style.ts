/** The survey map's five inks, shared by the page, the proof page and the one-file report. Fonts are added by each. */
export const STYLE = `
:root{--bg:#D3E4BD;--open:#FCFDF8;--ink:#15201B;--muted:#4A5A50;--before:#0B62A8;--after:#7A2A8C;--gain:#1B6B3A;--loss:#B3201A;--rule:#A9713F;--line:#C9D6BB;
--display:"Alegreya",Georgia,serif;--body:"Alegreya Sans","Gill Sans",sans-serif;--data:"Azeret Mono",ui-monospace,monospace}
*{box-sizing:border-box}
html{background:var(--open)}
body{margin:0;color:var(--ink);font:17px/1.45 var(--body);font-variant-numeric:lining-nums tabular-nums;-webkit-text-size-adjust:100%}
h1,h2,h3{font-family:var(--display);font-weight:800;margin:0;line-height:1.1}
h2{font-size:22px}h3{font-size:17px;margin-top:14px}
p{margin:0 0 .5em}a{color:var(--before);transition:color .15s}small{font-size:14px;color:var(--muted);font-weight:400}
a:hover{color:var(--after);text-decoration-thickness:2px}a:active{color:var(--ink)}
button{transition:background-color .15s,color .15s,transform .08s}
button:not([disabled]):active{transform:translateY(1px) scale(.98)}
tbody tr:hover>td,tbody tr:hover>th{background:#eef4e4}
code{font:13px/1.5 var(--data);overflow-wrap:anywhere}
:focus-visible{outline:3px solid var(--after);outline-offset:2px}
.collar{display:flex;flex-wrap:wrap;align-items:center;gap:4px 34px;padding:12px 26px;border-bottom:1.6px solid var(--ink)}
.brand{font:italic 900 30px/1 var(--display);color:var(--after);text-decoration:none}
.brand:hover{color:var(--ink)}
.brand:active,.collar nav a:active{transform:translateY(1px)}
.collar .name{color:var(--muted)}
.outcome{padding:14px 26px 12px;border-bottom:1px solid var(--line)}
.outcome h1{font-size:clamp(25px,3.6vw,42px);letter-spacing:-.01em}
.outcome h1 .nobody{display:block}
.outcome h1 .who{font-size:.8em}
.outcome h1 .alpha{display:block;margin-top:4px;font-family:var(--body);font-weight:400;font-size:.6em;color:var(--muted)}
.outcome p{color:var(--muted);margin:6px 0 0}
.outcome .asked{color:var(--ink);margin:0 0 5px}
.loses{color:var(--loss)}.gains{color:var(--gain)}
.map{background:var(--bg);border-bottom:1.6px solid var(--ink);position:relative;touch-action:pan-y}
.river{display:block;width:100%;height:auto}
.river .contours{fill:none;stroke:var(--rule);opacity:.55;stroke-linecap:round}
.river .bed{fill:none;stroke:var(--bg)}
.river .thread{fill:none;stroke:var(--before)}
.river .dry .thread{stroke:var(--after)}
.river g[hidden]{display:none}
.river .tint{fill:none;stroke:#D3B4DB}
.river .main .tint{stroke:#A9C9E3}
.river .main .thread{transition:stroke-dasharray .35s ease calc(var(--i)*45ms)}
.river .mark circle{fill:#fff;stroke:var(--ink);stroke-width:2.5}
.river .mark text{font:700 15px var(--body);fill:var(--ink);stroke:var(--bg);stroke-width:5;paint-order:stroke}
.river .water-name{font-family:var(--display);font-style:italic;font-weight:900;stroke:var(--bg);stroke-width:7;stroke-linejoin:round;paint-order:stroke}
.river .on-main{fill:var(--before)}.river .on-fork,.river .on-dry{fill:var(--after)}
.river .labels text{font:700 16px var(--body);font-variant-numeric:lining-nums tabular-nums;stroke:var(--bg);stroke-width:5;stroke-linejoin:round;paint-order:stroke}
.river .labels .gains{fill:var(--gain)}.river .labels .loses{fill:var(--loss)}
.river .on-the-fork text{font-size:19px}
.river .labels .held{font-size:22px;font-weight:900}
.river .leader{fill:none;stroke:var(--ink);stroke-width:.8;opacity:.7}
.river .miss circle{fill:var(--loss)}.river .miss text{font:700 17px var(--body);fill:var(--loss);stroke:var(--bg);stroke-width:5;paint-order:stroke}
.river [data-uid].hot.thread{stroke:var(--ink)}
.river text.hot{text-decoration:underline}
.legend{display:flex;flex-wrap:wrap;gap:4px 20px;padding:6px 26px;font-size:14px;color:var(--muted);border-bottom:1px solid var(--line)}
.legend i{display:inline-block;width:34px;height:0;border-top:4px solid var(--before);vertical-align:middle;margin-right:6px}
.legend .fork i{width:52px;height:4px;border:0;background:linear-gradient(90deg,var(--after) 26px,transparent 26px 31px,var(--after) 31px 35px,transparent 35px 40px,var(--after) 40px 44px,transparent 44px 48px,var(--after) 48px)}
.results{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1.25fr) minmax(230px,.85fr)}
.results>*{padding:16px 20px 20px}
.bank{border-right:1px solid var(--line)}
.bank h2{margin-bottom:6px}.bank.gain h2{color:var(--gain)}.bank.loss h2{color:var(--loss)}
.slot-head,.slot>summary{display:grid;grid-template-columns:32px minmax(58px,1fr) 56px minmax(20px,48px) 56px 60px;gap:6px;align-items:center}
.slot>summary .role{font-size:15px;color:var(--muted)}
.slot-head{font-size:14px;color:var(--muted);border-bottom:1px solid var(--line);padding-bottom:3px}
.slot{border-bottom:1px solid var(--line)}
.slot>summary{min-height:32px;cursor:pointer;list-style:none;padding:3px 0}
.slot>summary::-webkit-details-marker{display:none}
.slot>summary:hover,.slot.hot>summary{background:#eef4e4}
.slot[open]>summary{font-weight:700}
.slot .role{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.amt{text-align:right}.pct{text-align:right;font-weight:700}
.gains .pct{color:var(--gain)}.loses .pct{color:var(--loss)}
.bar{height:13px;position:relative;display:block}
.bar i{position:absolute;top:0;bottom:0}
.gains .bar i{left:0;background:var(--gain)}.loses .bar i{right:0;background:var(--loss)}
.opened{padding:6px 0 12px;font-size:15px;color:var(--ink)}
.opened table{width:100%;border-collapse:collapse;font-size:14px}
.opened th{text-align:left;font-weight:400;padding:2px 0}
.opened thead th{color:var(--muted)}.opened thead th+th{text-align:right;padding-left:8px}
.opened td{text-align:right;padding:2px 0 2px 8px;border-top:1px solid var(--line)}
.opened th{border-top:1px solid var(--line)}
.opened tr.differs{font-weight:700}
.opened table+table{margin-top:10px}.why{margin:4px 0;color:var(--muted)}
.hotkey{margin:0 0 6px}
.more>summary{cursor:pointer;padding:8px 0;color:var(--before);min-height:32px}
.more>summary:hover{text-decoration:underline}
.none{color:var(--muted)}
.results>.tail{grid-column:1/-1;border-top:1px solid var(--line);margin:0;padding:8px 20px;color:var(--muted);font-size:15px}
.results>.pots{grid-column:1/-1;margin:0;padding:9px 26px;border-bottom:1px solid var(--line);font-size:16px;color:var(--muted)}
.pots span{display:inline-block;margin-left:14px;color:var(--ink)}
.pct small{display:block;font-weight:400;font-size:12px;line-height:1.05}
.trust h2{margin-bottom:0}.trust p,.trust ul{margin:2px 0 0}.trust ul{padding-left:18px}
.check{font-weight:700}.check.bad{color:var(--loss)}
.hash{color:var(--muted)}
.next{padding:14px 26px;border-top:1.6px solid var(--ink);font-size:20px;margin:0}
.repeat{padding:0 26px 22px;margin:0;color:var(--muted);font-size:15px}
/* the notes span the row: they come after the trust column, which keeps its place beside the lists */
@media (min-width:1100px){.results>.tail{order:1}}
@media (max-width:1099px){.results{grid-template-columns:1fr 1fr}.results>.trust{grid-column:1/-1;border-top:1px solid var(--line)}.bank.loss{border-right:0}}
@media (max-width:699px){
.results{grid-template-columns:1fr}.bank{border-right:0;border-bottom:1px solid var(--line)}
.slot-head,.slot>summary{grid-template-columns:34px minmax(52px,1fr) 52px 26px 52px 56px;gap:5px}
.slot>summary{min-height:44px}
.collar,.outcome,.next{padding-left:16px;padding-right:16px}.results>*{padding-left:16px;padding-right:16px}.legend,.repeat{padding-left:16px;padding-right:16px}
}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
@media print{.map{break-inside:avoid}.slot>summary:hover{background:none}}
`
