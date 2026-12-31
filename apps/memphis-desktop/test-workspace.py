"""Linux WebKit test for Desktop navigation and argument forms. Run under Xvfb.

The injected transport supplies synthetic data. smoke.py separately exercises
actual IPC, window startup, a complete turn and persistence in the real engine.
"""
import json
from pathlib import Path
import sys
import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2

app = Path(__file__).resolve().parent
repo = app.parent.parent
catalog = json.loads((repo / "docs/generated/desktop-catalog.v1.json").read_text())
tools = json.loads((repo / "tests/fixtures/native-tool-contract.json").read_text())["tools"]
tiers = {tool["name"]: tool["tier"] for tool in catalog["tools"]}
for tool in tools:
    tool["tier"] = tiers[tool["name"]]

transport = """
window.calls = [];
window.testTier = 0;
const lab = {revision:0,measured:true,skills:[],proposals:[{signal:'tool_error_rate',times:[1700000000000,1700000060000]}]};
const fixture={revision:0,board:{projects:[],tasks:[],timeline:[],sources:[]},notes:[]};
window.__TAURI__ = {event:{listen: async()=>{}},core:{Channel:class {},invoke:async(name,args)=>{
    window.calls.push({name,args});
    switch(name){
    case 'chat':{
      const update=args.updates.onmessage;
      update({phase:'waiting'});
      update({phase:'thinking',reasoning_content:'hidden-marker'});
      if(!document.querySelector('.turn-activity:not([data-result]) .turn-phase')?.textContent.includes('analizuje')) throw Error('missing phase');
      update({phase:'start',call:1,tool:'memphis_exec',detail:'git'});
      update({phase:'end',call:1,failed:false,ms:25,output:'hidden-marker'});
      update({phase:'start',call:2,tool:'memphis_recall'});
      if(window.interrupt)throw Error('Przerwano');
      update({phase:'end',call:2,failed:true,ms:1500});
      update({text:'Odpowiedź'});
      return {text:'Odpowiedź',model:'test'};
    }
    case 'skill_lab':{
      const c=args.change;
      if(c){
        if(args.revision!==lab.revision)throw Error('wrong lab revision');
        if(c.kind==='prepare')return {text:'Umiejętność: '+lab.skills[0].name};
        if(c.kind==='save'){lab.skills.push({...c,id:'desktop-test',paused:false,helpful:null});lab.proposals=[];}
        else if(c.kind==='feedback'){lab.skills[0].helpful=c.helpful;lab.skills[0].paused=!c.helpful;}
        else throw Error('unexpected change');
        lab.revision++;
      }
      return JSON.parse(JSON.stringify(lab));
    }
    case 'desk':return JSON.parse(JSON.stringify(fixture));
    case 'requests':return [];
    case 'listen_close':return;
    case 'desk_note':return args.revision+1;
    case 'desk_edit':{
      const c=args.change;
      if(args.revision!==fixture.revision)throw Error('wrong board revision');
      if(c.kind==='project')fixture.board.projects.push({...c,id:'project-1'});
      if(c.kind==='task')fixture.board.tasks.push({...c,id:'b'.repeat(32),status:'queued',session:'desktop-b'});
      if(c.kind==='pin')fixture.board.sources.push({project:c.project,category:c.category,reference:c.reference});
      if(c.kind==='resolve')fixture.board.tasks[0].status=c.accept?'done':'cancelled';
      fixture.revision++;
      return JSON.parse(JSON.stringify(fixture));
    }
    case 'desk_run':
      fixture.board.tasks[0].status='review';fixture.revision++;return;
    case 'review_details':return {id:args.id,operations:[{tool:'memphis_exec',status:'unknown',operation:'mock-op'}]};
    case 'feature_catalog': return CATALOG_FIXTURE;
    case 'overview': return {version:'1.15.0',sessions:[],database:true,models:[
      {provider:'local-fallback',levels:[]},
      {provider:'minimax',model:'DeepSeek-Flash',levels:['none','low','medium','high','xhigh','max'],effort:'high'},
      {provider:'ollama',model:'synthetic:1',levels:[]}
    ],entries:2,chains:1,blocks:4};
    case 'tools': return TOOL_FIXTURE;
    case 'permissions': return {tier:window.testTier};
    case 'set_permissions': window.testTier=args.tier;return {tier:window.testTier,ceiling:2};
    case 'operations': return {backup:{state:'healthy',ageMs:60000},schedule:{enabled:1,count:3,running:1,failed:0}};
    case 'management': switch(args.area) {
      case 'tasks':return [{index:3,kind:'shell',enabled:true,status:'timed_out',runs:10}];
      case 'backups':return [{modified:1790000000000,bytes:102,checksumFile:true}];
      case 'skills':return [{id:'z1',name:'Żółw',tools:1,installed:true},{id:'z2',name:'Druga',tools:2,installed:true}];
      case 'apps':return null;
      case 'budget':return [{provider:'test-provider',day:100,month:350,dailyCap:100,monthlyCap:500,pending:1,unknown:1}];
      case 'audit':return {allowed:4,blocked:2,mitigated:0,error:0,invalid:0};
      case 'system':return {unit:'active',arch:'test64',cpus:4,peers:{total:2,online:1,offline:1}};
      default:throw Error('unknown tab');
    }
    case 'sessions':return args.after?{rows:[{id:'archiwum'}],next:null}
      :{rows:[{id:'test'}],next:['date','test']};
    case 'history':return args.before?{rows:[{role:'user',text:'początek'}],next:null}
      :{rows:Array.from({length:100},(_,i)=>({role:'user',text:'wiadomość '+(i+2)})),next:'2'};
    case 'recovery': return {total:3,review:1,running:1,detached:0,turns:[
      {status:'blocked',calls:1,pending:1,id:'a'.repeat(32)},
      {status:'running',calls:1,pending:1},{status:'interrupted',calls:0,pending:0}
    ]};
    case 'run_tool': return {ok:true,output:'fixture'};
    default:throw Error('unexpected IPC '+name);
    }
}}};
""".replace("CATALOG_FIXTURE", json.dumps(catalog)).replace("TOOL_FIXTURE", json.dumps(tools))

checks = """
(async()=>{
  const assert = (ok,why)=>{if(!ok)throw Error(why)};
  const tick = ()=>new Promise(done=>setTimeout(done,60));
  const click = selector=>{const el=document.querySelector(selector);assert(el,selector);el.click()};
  const shortcut = (key,ctrl=false)=>document.dispatchEvent(new KeyboardEvent('keydown',{key,ctrlKey:ctrl,altKey:!ctrl}));
  const query = value=>{
    const f=$('feature-search');f.value=value; f.dispatchEvent(new Event('input'));
  };
  const writes=()=>calls.filter(v=>v.name==='run_tool');
  $('prompt').value='niewysłany szkic';
  shortcut('p',true); await tick();
  assert(!$('centerView').hidden && document.activeElement===$('feature-search'),'Ctrl P');
  query('backup');
  assert($('centerView').textContent.includes('memphis backup'),'CLI search');
  click('.feature-results button'); assert($('options').textContent.includes('restore'),'CLI guide');
  $('modal').close();
  query('/status'); assert($('centerView').textContent.includes('/status'),'TUI search');
  query('memphis_wallet_sign'); click('.feature-results button');
  assert($('modal').open&&!document.querySelector('.tool-fields'),'non-native tool has no form');
  $('modal').close();
  shortcut('a');click('#agoraView .module-switch');assert(!$('workerView').hidden,'Worker');
  shortcut('s');await tick();
  assert($('operationsView').textContent.includes('Sprawdzona') && $('operationsView').textContent.includes('1 z 3'),'status');
  for (const [area,label] of Object.entries({tasks:'Przekroczony czas',backups:'102 B',skills:'Żółw',apps:'Brak lokalnego źródła',budget:'test-provider',audit:'Zablokowane',system:'test64'})){
    click('[data-area="'+area+'"]');await tick();
    assert(document.querySelector('.operations-grid').textContent.includes(label),'tab '+area);
    if(area==='budget')assert(document.querySelector('.operations-grid').textContent.includes('limit osiągnięty'),'cap');
    if(area==='skills'){
      const filter=document.querySelector('.area-controls input');
      filter.value='zolw';filter.dispatchEvent(new Event('input'));
      assert(document.querySelectorAll('.operations-grid article').length===1,'skills filter');
    }
  }
  shortcut('p',true);await tick();query('umiejetnosci');click('.feature-results button');await tick();
  assert(!$('operationsView').hidden && document.querySelector('.operations-grid').textContent.includes('Żółw'),'search shortcut');
  shortcut('r'); await tick();
  assert(!$('recoveryView').hidden && document.querySelectorAll('.turn-list .badge').length===1,'review pending only');
  assert($('recoveryView').textContent.includes('Brak zarejestrowanych')&&document.querySelectorAll('.turn-list button').length===1,'only pending can be reviewed');
  click('.turn-list button');await tick();
  assert($('modal').open&&$('options').textContent.includes('mock-op')&&!calls.some(v=>v.name==='review_terminal'),'review needs confirmation');
  $('modal').close();
  shortcut('t');await tick();
  const cards=[...document.querySelectorAll('#toolsView article')];
  assert(cards.length===NATIVE_COUNT,'native count');
  assert(cards.find(x=>x.textContent.includes('memphis_exec')).querySelector('button').disabled,'tier');
  state.busy=true;
  cards.find(x=>x.textContent.includes('memphis_journal')).querySelector('button').click();
  assert(!$('modal').open,'tool opened during generation');
  state.busy=false;
  const execLocked=()=>[...document.querySelectorAll('#toolsView article')]
    .find(x=>x.textContent.includes('memphis_exec')).querySelector('button').disabled;
  shortcut('u');await tick();click('.tier-pick button:last-child');await tick();
  shortcut('t');await tick();assert(!execLocked(),'tier increase');
  shortcut('u');await tick();click('.tier-pick button:first-child');await tick();
  shortcut('t');await tick();assert(execLocked(),'tier revocation');
  assert(!writes().length,'navigation executed a tool');
  shortcut('m',true);
  click('#memoryView .quick-actions button');await tick();
  const content=document.querySelector('#options [name=content]');
  assert(content&&content.required,'journal form');
  content.value='Zażółć';
  click('#options button.primary');await tick();
  assert(writes().length===1 && writes()[0].args.name==='memphis_journal','action');
  assert(JSON.stringify(writes()[0].args.args)===JSON.stringify({content:'Zażółć'}),'omit optional fields');
  click('#home');assert($('prompt').value==='niewysłany szkic','draft lost');
  shortcut('k',true);await tick();click('#options button.discover');await tick();
  assert(document.querySelectorAll('.session-options button').length===2,'next sessions');
  click('.session-options button:last-child');await tick();
  assert(state.session==='archiwum'&&!$('older').hidden,'older conversation');
  assert($('thread').childElementCount===100,'initial page size');
  $('prompt').value='drugi szkic';
  click('#choose');click('#options button:nth-child(2)');await tick();
  assert(model().model==='DeepSeek-Flash'&&state.level==='high'&&!$('reason').hidden,'DeepSeek defaults');
  click('#reason');click('#options button:nth-child(6)');await tick();
  assert(state.level==='max','DeepSeek effort');
  click('#choose');click('#options button:nth-child(3)');await tick();
  assert($('reason').hidden&&!state.level&&model().provider==='ollama','stale reasoning level');
  assert(state.session==='archiwum'&&$('thread').childElementCount===100,'model switch changed history');
  click('#older');await tick();
  assert($('thread').firstElementChild.textContent==='początek'&&$('older').hidden,'history order');
  const transcript=()=>[...$('thread').children].map(el=>el.textContent);
  const expected=['początek',...Array.from({length:100},(_,i)=>'wiadomość '+(i+2))];
  assert(JSON.stringify(transcript())===JSON.stringify(expected),'101 messages in sequence');
  assert($('prompt').value==='drugi szkic','history overwrote draft');
  click('#new');await tick();
  assert($('prompt').value==='niewysłany szkic'&&$('thread').childElementCount===0,'new chat');
  await openSession('archiwum');click('#older');await tick();
  assert(JSON.stringify(transcript())===JSON.stringify(expected),'reopened session without duplicates');
  assert($('prompt').value==='drugi szkic','draft lost on reopen');
  assert(writes().length===1,'pagination executed a tool');
  assert([...document.querySelectorAll('main>section')].filter(s=>!s.hidden).length===1,'multiple routes');
  shortcut('d');await tick();
  assert(!$('missionView').hidden && $('missionView').textContent.includes('Sprawdzona'),'mission status');
  click('.mc-content button.primary');$('project-name').value='Projekt testowy';click('#options button.primary');await tick();
  assert($('mc-project').value==='project-1','new project');
  click('#mc-new-task');$('task-text').value='Pokaż <img> i Łódź';click('#options button.primary');await tick();
  assert(document.querySelector('.mc-prompt').textContent.includes('<img>')&&!document.querySelector('.mc-card img'),'plain task');
  assert(!calls.some(v=>v.name==='desk_run'),'creating a task must not run it');
  click('.mc-card .mc-go');await tick();
  assert($('modal').open && !calls.some(v=>v.name==='desk_run'),'separate confirmation');
  click('#options button.primary');await tick();
  assert(calls.filter(v=>v.name==='desk_run').length===1 && document.querySelector('.mc-tag.review'),'one assignment');
  click('.mc-card .mc-go');click('#options button.primary');await tick();
  assert(document.querySelector('.mc-tag.done'),'explicit review');
  click('[data-section="agents"]');assert(document.querySelector('.mc-content').textContent.includes('Przyjęte'),'agent');
  click('[data-section="drafts"]');assert(document.querySelectorAll('.mc-link').length>=2,'drafts');
  mission.attach('file','/tmp/sample.txt');click('#options button');await tick();
  assert(document.querySelector('.mc-content').textContent.includes('sample.txt'),'pinned file');
  assert(!calls.some(v=>v.name==='list_dir'),'no automatic file read');
  click('[data-section="tasks"]');
  assert(document.querySelector('#missionView').scrollWidth<=document.querySelector('#missionView').clientWidth+1,'compact width');
  assert(!calls.some(v=>v.name==='review_terminal'),'no automatic acknowledgement');
  window.show('chat');
  message('assistant','Oceń <img> i pomiary.');click('.reply-actions button:last-child');await tick();
  assert(document.querySelector('.skill-pane textarea').value==='Oceń <img> i pomiary.' && !$('options').querySelector('img'),'reply as untrusted text');
  $('modal').close();
  shortcut('s');await tick();click('[data-area="skills"]');await tick();
  const changes=()=>calls.filter(v=>v.name==='skill_lab' && v.args.change);
  const option=label=>{const b=[...document.querySelectorAll('#options button')].find(v=>v.textContent.startsWith(label));assert(b,label);b.click()};
  click('.skill-proposal button');option('Sprawdź skutki');option('Anuluj');
  assert(!changes().length,'preview wrote data');
  click('.skill-proposal button');document.querySelector('.skill-pane input').value='Pomoc <img>';
  option('Sprawdź skutki');
  assert(!$('options').querySelector('img') && $('options').textContent.includes('bez dodatkowego szyfrowania'),'plain preview');
  option('Zapisz w tym profilu');await tick();
  assert(changes().length===1 && document.querySelector('.skill-row'),'save once');
  const before=$('prompt').value;
  const dispatched=()=>calls.filter(v=>['run_tool','chat','desk_run'].includes(v.name)).length;
  const old=dispatched();
  click('.skill-row button');option('Wstaw do szkicu');await tick();
  assert($('prompt').value.startsWith(before)&&$('prompt').value.includes('Pomoc <img>') && old===dispatched(),'no implicit dispatch');
  shortcut('s');await tick();click('[data-area="skills"]');await tick();
  click('.skill-row button');option('Nie pomogła');option('Oceń i wstrzymaj');await tick();
  click('.skill-row button');
  assert(!$('options').textContent.includes('Wstaw do szkicu') && !$('options').textContent.includes('Eksportuj'),'paused skill');
  assert($('modal').scrollWidth <= $('modal').clientWidth+1,'compact skill dialog');
  option('Utwórz wariant');
  assert(!document.querySelector('.skill-pane input').value && document.querySelector('.skill-pane textarea').value.includes('potwierdzony wynik'),'new variant keeps steps and needs a new name');
  option('Anuluj');
  assert(changes().length===3 && old===dispatched(),'no implicit save on fork or send on feedback');
  window.show('chat');
  $('prompt').value='Test aktywności';
  await send({preventDefault(){}});
  const trace=document.querySelector('.turn-activity');
  assert(trace?.open && trace.querySelector('[data-state=failed]'),'failed tool remains visible');
  assert(trace.textContent.includes('git')&&trace.textContent.includes('25 ms')&&trace.textContent.includes('1.5 s'),'labels and durations');
  assert(!trace.textContent.includes('hidden-marker') && trace.scrollWidth<=trace.clientWidth+1,'no private output or overflow');
  window.interrupt=true;
  $('prompt').value='Następne pytanie';
  await send({preventDefault(){}});
  assert(document.querySelectorAll('.turn-activity').length===2,'activity stays with turn');
  assert(document.querySelector('.turn-activity [data-state=unknown]')&&$('prompt').value==='Następne pytanie','unconfirmed operation and draft');
  document.title='PASS';
})().catch(err=>{document.title='FAIL '+err.message});
""".replace("NATIVE_COUNT", str(len(tools)))

manager = WebKit2.UserContentManager()
manager.add_script(WebKit2.UserScript.new(transport, WebKit2.UserContentInjectedFrames.TOP_FRAME,
                                          WebKit2.UserScriptInjectionTime.START, None, None))
view = WebKit2.WebView.new_with_user_content_manager(manager)
window = Gtk.Window()
window.add(view)
window.set_default_size(740, 560)
result = "TIMEOUT"


def finish(*_):
    global result
    title = view.get_title() or ""
    if title == "PASS" or title.startswith("FAIL "):
        result = title
        Gtk.main_quit()


def loaded(webview, event):
    if event == WebKit2.LoadEvent.FINISHED:
        webview.evaluate_javascript(checks, -1, None, None, None, None, None)


view.connect("notify::title", finish)
view.connect("load-changed", loaded)
window.show_all()
view.load_uri((app / "ui/index.html").as_uri())
GLib.timeout_add_seconds(25, Gtk.main_quit)
Gtk.main()
print(result)
sys.exit(0 if result == "PASS" else 1)
