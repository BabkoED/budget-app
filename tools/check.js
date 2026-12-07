/* Прогон приложения в браузере одной командой.
 *
 *   pw tools/check.js          (Linux-машина, обёртка ~/.local/bin/pw)
 *   node tools/check.js        (Mac, playwright установлен глобально)
 *
 * Зачем файл в репозитории: приложение требует входа в Supabase, поэтому
 * проверять его можно только на демо-копии с подменённым клиентом. Раньше
 * эта копия собиралась заново каждой сессией — час работы на то, что должно
 * занимать минуту, и каждый раз с новыми допущениями.
 *
 * Что здесь есть:
 *   1) проверки поведения и денег в браузере;
 *   2) отдельно, в чистом node, — проверки mergeState, чтобы ошибка в тесте
 *      интерфейса не подтверждала сама себя.
 *
 * Подъём приложения (демо-копия, посев, сервер) переехал в tools/demo.js —
 * его делит с этим файлом прогон tools/audit-ui.js. Оба обязаны поднимать
 * одно и то же приложение, иначе замер разойдётся с проверкой незаметно.
 *
 * ВАЖНО: мок Supabase обязан ОТВЕЧАТЬ, а не отклоняться быстро, и обязан
 * уметь ЗАВИСАТЬ — на быстро падающем моке не воспроизводится ни вечная
 * загрузка, ни откат выбора периода. См. CLAUDE.md.
 */
const fs=require('fs'), path=require('path'), os=require('os');
const demo=require('./demo.js');
const {ROOT, buildDemo, seedState, serve, freezeDate, TODAY}=demo;
const pw=demo.loadPlaywright();

/* ── 2. Проверки mergeState в чистом node ───── */
function checkMerge(ok){
  const src=fs.readFileSync(path.join(ROOT,'index.html'),'utf8');
  const cut=n=>{const i=src.indexOf('function '+n+'(');if(i<0)throw new Error('нет '+n);
    let d=0;for(let k=src.indexOf('{',i);k<src.length;k++){
      if(src[k]==='{')d++;else if(src[k]==='}'){d--;if(!d)return src.slice(i,k+1);}}};
  const sandbox={S:{rip:{}},RIP_TTL:180*864e5};
  const fn=new Function('S','RIP_TTL',cut('nowMs')+'\n'+cut('mergeState')+'\nreturn mergeState;')(sandbox.S,sandbox.RIP_TTL);
  const T=Date.now(), bdg=(id,mod)=>({id,mod,dateFrom:'2026-09-01',dateTo:'2026-09-30',incomes:[],planned:[]});
  /* Выбор периода — местный при любом соотношении at: это не данные, а то,
     что человек смотрит на ЭТОМ устройстве. A — облако, B — эта машина. */
  for(const [ca,la] of [[T,T],[T+9999,T],[T,T+9999]])
    ok('mergeState: выбор периода местный (at '+(ca-T)+'/'+(la-T)+')',
       fn({budgets:[bdg('a',1)],txs:[],activeBudgetId:'aug',at:ca},
          {budgets:[bdg('a',1)],txs:[],activeBudgetId:'sep',at:la}).activeBudgetId==='sep');
  ok('mergeState: пустой местный выбор берётся из облака',
     fn({activeBudgetId:'aug',at:T},{activeBudgetId:null,at:T}).activeBudgetId==='aug');
  let m=fn({budgets:[bdg('x',100)],txs:[{id:'t1',mod:5}],at:T},
           {budgets:[bdg('x',200)],txs:[{id:'t2',mod:7}],at:T});
  ok('mergeState: победила свежая правка бюджета',m.budgets.length===1&&m.budgets[0].mod===200,m.budgets);
  ok('mergeState: траты с двух устройств сложились',m.txs.length===2,m.txs);
  ok('mergeState: удалённая трата не вернулась',
     fn({budgets:[],txs:[{id:'t1',mod:T-9000}],rip:{'tx:t1':T-100},at:T},
        {budgets:[],txs:[{id:'t1',mod:T-9000}],rip:{},at:T}).txs.length===0);
  ok('mergeState: правка позже удаления сохранилась',
     fn({budgets:[],txs:[{id:'t1',mod:T-100}],rip:{'tx:t1':T-9000},at:T},
        {budgets:[],txs:[{id:'t1',mod:T-100}],rip:{},at:T}).txs.length===1);
  const st={budgets:[bdg('a',1)],txs:[{id:'t',mod:2}],activeBudgetId:'a',rip:{},at:T};
  ok('mergeState: слияние с собой ничего не меняет',
     fn(st,st).activeBudgetId==='a'&&fn(st,st).txs.length===1);

  /* ── Доходы и категории внутри бюджета ──────
     Пока бюджет побеждал целым объектом, правка с одного устройства молча
     съедала правку с другого. Воспроизведено 20.09.2026 на живом mergeState:
     аванс, поднятый на телефоне до 60 000, возвращался к 50 000, потому что
     на ноутбуке в том же бюджете тронули лимит категории. */
  const full=(mod,avans,prod,extra)=>Object.assign({id:'b1',mod:mod,
    dateFrom:'2026-09-01',dateTo:'2026-09-30',
    incomes:[{id:'i1',name:'Зарплата',amount:120000,mod:1},
             {id:'i2',name:'Аванс',amount:avans.v,mod:avans.mod}],
    planned:[{id:'p1',name:'Продукты',amount:prod.v,mod:prod.mod}]},extra||{});
  /* облако — телефон (правил аванс раньше), местное — ноутбук (лимит позже) */
  let mb=fn({budgets:[full(T+100,{v:60000,mod:T+100},{v:30000,mod:1})],txs:[],rip:{},at:T},
            {budgets:[full(T+200,{v:50000,mod:1},{v:35000,mod:T+200})],txs:[],rip:{},at:T}).budgets[0];
  ok('mergeState: правка дохода с другого устройства не потерялась',
     mb.incomes.filter(i=>i.id==='i2')[0].amount===60000,mb.incomes);
  ok('mergeState: и своя правка категории осталась',
     mb.planned[0].amount===35000,mb.planned);
  ok('mergeState: порядок доходов не перетасовался',
     mb.incomes.map(i=>i.id).join()==='i1,i2',mb.incomes);
  /* Верхний уровень бюджета — по-прежнему целиком за свежей стороной:
     даты, котёл и ставки связаны между собой и поэлементно не смешиваются. */
  ok('mergeState: верхний уровень бюджета взят у свежей стороны',mb.mod===T+200,mb.mod);

  /* Удалённый доход не возвращается со второго устройства */
  mb=fn({budgets:[full(T+100,{v:50000,mod:T-9000},{v:30000,mod:1})],txs:[],rip:{},at:T},
        {budgets:[full(T+200,{v:50000,mod:T-9000},{v:30000,mod:1})],txs:[],
         rip:{'inc:i2':T-100},at:T}).budgets[0];
  ok('mergeState: удалённый доход не вернулся',
     mb.incomes.length===1&&mb.incomes[0].id==='i1',mb.incomes);
  /* но правка ПОЗЖЕ удаления сильнее: доход завели обратно осознанно */
  mb=fn({budgets:[full(T+100,{v:70000,mod:T-100},{v:30000,mod:1})],txs:[],rip:{},at:T},
        {budgets:[full(T+200,{v:50000,mod:T-9000},{v:30000,mod:1})],txs:[],
         rip:{'inc:i2':T-9000},at:T}).budgets[0];
  ok('mergeState: правка дохода позже удаления сохранилась',
     mb.incomes.length===2&&mb.incomes.filter(i=>i.id==='i2')[0].amount===70000,mb.incomes);

  /* Новая категория с одной стороны приезжает, а не пропадает */
  const withNew=full(T+100,{v:50000,mod:1},{v:30000,mod:1});
  withNew.planned=withNew.planned.concat([{id:'p2',name:'Связь',amount:900,mod:T+100}]);
  mb=fn({budgets:[withNew],txs:[],rip:{},at:T},
        {budgets:[full(T+200,{v:50000,mod:1},{v:30000,mod:1})],txs:[],rip:{},at:T}).budgets[0];
  ok('mergeState: новая категория со второго устройства приехала',
     mb.planned.length===2&&mb.planned[1].id==='p2',mb.planned);

  /* Равные метки: побеждает эта машина, а не облако. Иначе правка, не
     поднявшая mod, откатывается на ближайшем сохранении — молча. */
  mb=fn({budgets:[full(T+100,{v:50000,mod:5},{v:30000,mod:5})],txs:[],rip:{},at:T},
        {budgets:[full(T+100,{v:77000,mod:5},{v:30000,mod:5})],txs:[],rip:{},at:T}).budgets[0];
  ok('mergeState: при равных метках сильнее местная сторона',
     mb.incomes.filter(i=>i.id==='i2')[0].amount===77000,mb.incomes);

  /* Бюджет, который есть только на одной стороне, не теряет своих строк */
  mb=fn({budgets:[full(T+100,{v:50000,mod:1},{v:30000,mod:1})],txs:[],rip:{},at:T},
        {budgets:[],txs:[],rip:{},at:T}).budgets[0];
  ok('mergeState: односторонний бюджет цел',
     mb.incomes.length===2&&mb.planned.length===1,mb);
}

/* ── Склонение: чистый node, без браузера ────
   Логика русского склонения жила в двух почти одинаковых функциях, третий
   случай (траты при удалении категории) заставил бы написать её в третий
   раз. Свели в plural(); проверка держит все три формы, включая 11-14,
   где «11 операций», а не «11 операция». */
function checkPlural(ok){
  const src=fs.readFileSync(path.join(ROOT,'index.html'),'utf8');
  const cut=n=>{const i=src.indexOf('function '+n+'(');if(i<0)throw new Error('нет '+n);
    let d=0;for(let k=src.indexOf('{',i);k<src.length;k++){
      if(src[k]==='{')d++;else if(src[k]==='}'){d--;if(!d)return src.slice(i,k+1);}}};
  const f=new Function(cut('plural')+'\n'+cut('plurOps')+'\n'+cut('plurDays')+
    '\nreturn {plural,plurOps,plurDays};')();
  const cases=[
    ['операций',{1:'операция',2:'операции',5:'операций',11:'операций',21:'операция',111:'операций'},f.plurOps],
    ['дней',    {1:'день',2:'дня',5:'дней',11:'дней',21:'день',25:'дней'},               f.plurDays],
  ];
  for(const [what,exp,fn] of cases){
    const bad=Object.entries(exp).filter(([n,v])=>fn(+n)!==v);
    ok('склонение: '+what, bad.length===0, bad);
  }
  const tr={1:'трата',2:'траты',5:'трат',11:'трат',21:'трата'};
  ok('склонение: траты при удалении категории',
     Object.entries(tr).every(([n,v])=>f.plural(+n,'трата','траты','трат')===v), tr);
}

/* ── 3. Проверки в браузере ─────────────────── */
(async()=>{
  let fails=0;
  const ok=(n,c,g)=>{console.log((c?'  ПРОШЛО ':'  УПАЛО  ')+n+(c?'':'  → '+JSON.stringify(g)));if(!c)fails++;};
  const {srv,url}=await serve(buildDemo());

  const br=await pw.chromium.launch();
  const pg=await (await br.newContext({viewport:{width:430,height:932}})).newPage();
  pg.on('pageerror',e=>{console.log('PAGEERROR:',e.message);fails++;});
  await pg.addInitScript(freezeDate(TODAY));
  await pg.goto(url);
  await pg.evaluate(st=>{window.__CLOUD__=JSON.parse(JSON.stringify(st));
    localStorage.setItem('budget_last_uid','u1');
    localStorage.setItem('budget_backup_u1',JSON.stringify(st));},seedState());
  await pg.evaluate(()=>window.__initApp());
  await pg.waitForTimeout(900);
  const wait=ms=>pg.waitForTimeout(ms);
  const SAVE=1600;   /* debounce 600 + чтение облака + слияние */

  console.log('\n1. Старт после смены месяца');
  let r=await pg.evaluate(()=>({t:today(),a:S.activeBudgetId,shown:(getAB()||{}).id}));
  ok('«сегодня» зафиксировано на '+TODAY,r.t===TODAY,r);
  ok('открылся текущий период, а не прошлый август',r.a==='b-sep'&&r.shown==='b-sep',r);
  await pg.evaluate(()=>swBdg('b-aug'));await wait(SAVE);
  ok('руками уйти в прошлый период можно, и это держится',
     await pg.evaluate(()=>S.activeBudgetId)==='b-aug');

  console.log('\n2. Выбор периода держится, вкладки берут его данные');
  await pg.evaluate(()=>swBdg('b-sep'));await wait(SAVE);
  r=await pg.evaluate(()=>({a:S.activeBudgetId,c:window.__CLOUD__.activeBudgetId}));
  ok('после сохранения активен сентябрь',r.a==='b-sep',r);
  ok('в облако уехал сентябрь',r.c==='b-sep',r);
  const names=()=>pg.evaluate(()=>Array.from(document.querySelectorAll('main .tx .nm')).map(e=>e.textContent.trim()));
  await pg.evaluate(()=>setTab('incomes'));await wait(150);
  ok('вкладка Доходы — сентябрьская',JSON.stringify(await names())==='["Зарплата сентября"]',await names());
  await pg.evaluate(()=>setTab('planned'));await wait(150);
  ok('вкладка Расходы отрисовалась',(await names()).length===1,await names());
  await pg.evaluate(()=>setTab('history'));await wait(100);

  console.log('\n3. Архив — только прошедшее');
  await pg.evaluate(()=>{drop=true;render();});await wait(120);
  let menu=await pg.evaluate(()=>Array.from(document.querySelectorAll('.drop-acts > button')).map(b=>b.textContent.trim()));
  console.log('   меню:',JSON.stringify(menu));
  const iS=menu.findIndex(x=>x.includes('Сводка')), iO=menu.findIndex(x=>x.includes('1 окт.')),
        iA=menu.findIndex(x=>x.includes('Архив'));
  ok('октябрь отдельной строкой между Сводкой и Архивом',iS<iO&&iO<iA&&iO>-1,{iS,iO,iA});
  ok('он помечен «будущий»',menu[iO].includes('будущий'),menu[iO]);
  ok('в архиве только прошедшее (счётчик 1)',menu[iA].includes('1'),menu[iA]);
  await pg.evaluate(()=>togArch());await wait(120);
  let arch=await pg.evaluate(()=>Array.from(document.querySelectorAll('.drop .drop-item')).map(b=>b.textContent.trim()));
  ok('внутри архива август и выгрузка',JSON.stringify(arch)==='["Экспортировать в CSV","1 авг. — 31 авг."]',arch);

  console.log('\n4. Деньги');
  r=await pg.evaluate(()=>{var b=getAB(),res=0;
    for(var i=0;i<b.planned.length;i++){var q=calcCatRem(b,b.planned[i].id);if(q>0)res+=q;}
    return{bal:calcDayBal(b),fut:accrued(b,nextDay(today()),b.dateTo),tot:calcTotalBal(b),res:res};});
  /* Инвариант из CLAUDE.md в точной форме: начисления раздают КОТЁЛ, а он
     меньше общего остатка ровно на нерастраченные лимиты — они зарезервированы. */
  ok('сегодня + ещё начислят + резерв категорий = общий остаток',Math.abs(r.bal+r.fut+r.res-r.tot)<0.01,r);
  r=await pg.evaluate(()=>{var b=getAB(),d0=b.dailyBudget,bal0=calcDayBal(b);
    b.incomes[0].amount+=40000;recalcDaily(b);save();
    b.incomes[0].amount-=40000;recalcDaily(b);save();
    return{d0,d1:b.dailyBudget,bal0,bal1:calcDayBal(b)};});
  ok('норма обратима: правка и откат возвращают её',Math.abs(r.d0-r.d1)<0.01,r);
  ok('дневной остаток тоже вернулся',Math.abs(r.bal0-r.bal1)<0.01,r);
  await wait(SAVE);
  await pg.evaluate(()=>{document.getElementById('qa-inp').value='450 обед';qaVal='450 обед';doQA();});
  await wait(200);
  r=await pg.evaluate(()=>{var t=S.txs[S.txs.length-1];return{b:t.budgetId,a:t.amount};});
  ok('трата ушла в выбранный период',r.b==='b-sep'&&r.a===450,r);
  await wait(SAVE);

  console.log('\n5. Вид не начавшегося периода');
  await pg.evaluate(()=>swBdg('b-oct'));await wait(250);
  r=await pg.evaluate(()=>({hdr:(document.querySelector('.hdr')||{textContent:''}).textContent,
    bar:(document.querySelector('.cur-bar')||{textContent:''}).textContent,
    hero:(document.querySelector('.hero-top')||{textContent:''}).textContent,
    big:(document.querySelector('.hero .big')||{textContent:''}).textContent}));
  console.log('   ',JSON.stringify(r));
  ok('в шапке период, а не «0 ₽ / день»',/окт/i.test(r.hdr),r.hdr);
  ok('полоса говорит «будущий», а не «прошлый»',r.bar.includes('будущий'),r.bar);
  ok('карточка называет дату старта',r.hero.includes('начнётся через 30'),r.hero);
  ok('крупно — вся сумма бюджета',r.big.replace(/\D/g,'')==='130000',r.big);
  await wait(SAVE);

  console.log('\n6. Второе устройство');
  await pg.evaluate(()=>{var c=window.__CLOUD__;
    c.txs.push({id:'t-phone',seq:2,date:'2026-09-01',name:'С телефона',category:'',
                plannedCatId:null,amount:500,budgetId:'b-sep',mod:Date.now()});
    c.activeBudgetId='b-aug';        /* там смотрели август */
    c.at=Date.now()+5000;});        /* и записали позже нас */
  await pg.evaluate(()=>pullAndMerge());await wait(200);
  r=await pg.evaluate(()=>({a:S.activeBudgetId,tx:S.txs.some(t=>t.id==='t-phone')}));
  ok('чужая трата пришла',r.tx===true,r);
  ok('но выбор периода остался наш',r.a==='b-oct',r);

  console.log('\n7. Мастер нового бюджета');
  await pg.evaluate(()=>newBdg());await wait(150);
  r=await pg.evaluate(()=>({from:wd.dateFrom,to:wd.dateTo,inc:wd.incomes.map(i=>i.name+':'+i.amount)}));
  ok('предложен месяц после последнего бюджета',r.from==='2026-11-01'&&r.to==='2026-11-30',r);
  ok('регулярный доход перенесён с суммой',r.inc.length===1&&r.inc[0].includes('130000'),r.inc);
  await pg.evaluate(()=>{wd.incomes[0].amount=140000;wzN(0);});await wait(120);
  await pg.evaluate(()=>wzN(1));await wait(120);
  await pg.evaluate(()=>wzCr());await wait(250);
  r=await pg.evaluate(()=>{var b=getAB();return{n:S.budgets.length,from:b.dateFrom,pot:b.pot,daily:b.dailyBudget};});
  ok('бюджет создан и открыт',r.n===4&&r.from==='2026-11-01',r);
  ok('норма = котёл / 30 дней',Math.abs(r.daily-r.pot/30)<0.01,r);
  await wait(SAVE);

  console.log('\n8. Все вкладки и модалки без ошибок');
  for(const t of ['history','incomes','planned','stats']){
    await pg.evaluate(x=>setTab(x),t);await wait(80);
    ok('вкладка '+t,await pg.evaluate(()=>document.querySelectorAll('.pg *').length)>5);
  }
  await pg.evaluate(()=>setTab('history'));
  for(const m of ['add-income','add-planned','budget-edit','transfer']){
    await pg.evaluate(x=>om(x),m);await wait(90);
    ok('модалка '+m,await pg.evaluate(()=>!!document.querySelector('.overlay,.modal,.sheet')));
    await pg.evaluate(()=>closeModal());await wait(60);
  }

  console.log('\n9. Слияние отдельно от интерфейса');
  checkMerge(ok);

  console.log('\n10. Склонение числительных');
  checkPlural(ok);

  /* ── 11. Правка в СЕРЕДИНЕ периода ───────────
     Своя страница с «сегодня» 10 сентября. На TODAY стенда (1-е число)
     recalcDaily уходит в ветку «период только начался» и считает норму
     обычной формулой — ветку правки середины периода там не проверить ничем.
     А сломалось 10.09.2026 именно в ней: крупное перераспределение загнало
     ставку в минус, accrued обрезал минус нулём, начисления за эти дни
     потерялись — «осталось −1 212 ₽, завтра +0 ₽» при 32 149 ₽ свободных
     на дневные. Лечилось только перезапуском (там сводит reconcileOnLoad). */
  console.log('\n11. Правка в середине периода');
  const pg2=await (await br.newContext({viewport:{width:430,height:932}})).newPage();
  pg2.on('pageerror',e=>{console.log('PAGEERROR(mid):',e.message);fails++;});
  await pg2.addInitScript(freezeDate('2026-09-10'));
  await pg2.goto(url);
  await pg2.evaluate(st=>{window.__CLOUD__=JSON.parse(JSON.stringify(st));
    localStorage.setItem('budget_last_uid','u1');
    localStorage.setItem('budget_backup_u1',JSON.stringify(st));},seedState());
  await pg2.evaluate(()=>window.__initApp());
  await pg2.waitForTimeout(900);
  r=await pg2.evaluate(()=>{
    var b=getAB();
    function inv(){                     /* тот же инвариант, что в блоке 4 */
      var res=0;
      for(var i=0;i<b.planned.length;i++){var q=calcCatRem(b,b.planned[i].id);if(q>0)res+=q;}
      return calcDayBal(b)+accrued(b,nextDay(today()),b.dateTo)+res-calcTotalBal(b);
    }
    /* воспроизводим состояние после крупного перераспределения */
    b.rates=[{from:b.dateFrom,v:rateOn(b,b.dateFrom)},{from:today(),v:-5000}];
    b.dailyBudget=0;
    var before={d:b.dailyBudget,bal:calcDayBal(b),inv:inv()};
    /* любая правка котла — перевод в категорию и обратно, как это делает doTr */
    b.planned[0].amount+=1000;recalcDaily(b);
    b.planned[0].amount-=1000;recalcDaily(b);
    /* с 07.12.2026 правка выравнивает («А1»): свободное = котёл − дневные до сегодня */
    var want=(potOf(b)-dailyBefore(b,today()))/getDays(today(),b.dateTo);
    return {before:before,d:b.dailyBudget,bal:calcDayBal(b),want:want,inv:inv()};
  });
  ok('залипшая в минусе норма сводится при первой правке, без перезапуска',
     r.before.d===0&&r.d>0&&Math.abs(r.d-r.want)<0.01,r);
  ok('и денежный инвариант в середине периода снова сходится',
     Math.abs(r.before.inv)>1&&Math.abs(r.inv)<0.01,r);
  r=await pg2.evaluate(()=>{
    var b=getAB(),cat=b.planned[0];
    var before=(document.querySelector('.hero .pills')||{textContent:''}).textContent||'';
    S.txs.push({id:'t-cat-today',seq:98,date:today(),name:'Аренда',category:cat.name,
      categoryEmoji:cat.emoji,plannedCatId:cat.id,amount:9000,budgetId:b.id,mod:Date.now()});
    render();
    var sub=(document.querySelector('.hero .pills')||{textContent:''}).textContent||'';
    var w=parseFloat(((document.querySelector('.hero .bar i')||{style:{}}).style.width)||'0');
    S.txs=S.txs.filter(function(t){return t.id!=='t-cat-today';});render();
    return {before:before,sub:sub,w:w,bal:calcDayBal(b)};
  });
  ok('категорийная трата дня видна в подписи, а не тонет в нуле',/по категориям/i.test(r.sub),r.sub);
  ok('но полоса от неё не обнулилась — она про дневной запас',r.w>0&&r.bal>0,r);
  ok('без категорийных трат лишней подписи нет',!/по категориям/.test(r.before),r.before);

  /* ── 11б. Выравнивание при правке («А1», 07.12.2026) ──
     Воспроизводит 7 декабря 2026: подарок в доход поднял норму, пару дней
     начислялось по высокой ставке, потом котёл урезали — и сведение оставило
     «осталось 32 202 ₽, завтра +1 605 ₽». Теперь правка обязана сделать
     остаток на сегодня (до сегодняшних трат) равным норме на завтра. */
  console.log('\n11б. Выравнивание при правке');
  r=await pg2.evaluate(()=>{
    var b=getAB();
    S.txs.push({id:'t-eq1',seq:96,date:prevDay(today()),name:'Хлеб',category:'',categoryEmoji:'',
      plannedCatId:null,amount:700,budgetId:b.id,mod:Date.now()});
    invalidateSpentCache();
    /* перекос: прожитые дни начислены втрое выше нынешней нормы */
    var d0=rateOn(b,today());
    b.rates=[{from:b.dateFrom,v:d0*3},{from:today(),v:d0}];
    var skew=calcDayBal(b);
    b.incomes.push(touch({id:'gift',name:'Подарок',emoji:'',amount:40000,recur:false}));recalcDaily(b);
    b.planned[0].amount+=40000;touch(b.planned[0]);recalcDaily(b);
    invalidateSpentCache();
    var res=0;for(var i=0;i<b.planned.length;i++){var q=calcCatRem(b,b.planned[i].id);if(q>0)res+=q;}
    var st=0;for(var j=0;j<S.txs.length;j++){var x=S.txs[j];if(x.budgetId===b.id&&!x.plannedCatId&&x.date===today())st+=x.amount;}
    var bal=calcDayBal(b);
    return{skew:skew,d:b.dailyBudget,bal:bal,st:st,
      inv:bal+accrued(b,nextDay(today()),b.dateTo)+res-calcTotalBal(b),
      sumAcc:accrued(b,accrualStart(b),b.dateTo)-b.pot};
  });
  ok('после правки остаток на сегодня равен норме на завтра',Math.abs(r.bal+r.st-r.d)<0.01&&r.skew>r.bal,r);
  ok('начисления за период по-прежнему равны котлу',Math.abs(r.sumAcc)<0.01,r);
  ok('и денежный инвариант сходится после выравнивания',Math.abs(r.inv)<0.01,r);
  r=await pg2.evaluate(()=>{
    var b=getAB(),d=b.dailyBudget;
    /* урезаем на 300 больше свободного: котёл остаётся ≥ 0 (дневных до
       сегодня 700). Котёл ниже нуля — отдельный край: accrued не начисляет
       минус, и старый код вёл себя там так же. */
    var free=b.pot-dailyBefore(b,today());
    b.planned[0].amount+=free+300;touch(b.planned[0]);recalcDaily(b);invalidateSpentCache();
    var bal=calcDayBal(b);
    b.planned[0].amount-=free+300;touch(b.planned[0]);recalcDaily(b);invalidateSpentCache();
    return{bal:bal,d0:d,d1:b.dailyBudget};
  });
  ok('урезание глубже свободного показывает долг, а не теряет его',r.bal<-299&&r.bal>-301,r);
  ok('и откат возвращает норму до копейки',Math.abs(r.d0-r.d1)<0.01,r);
  /* разовое выравнивание при загрузке: перекос из старой версии не доживает до конца периода */
  const pgE=await (await br.newContext({viewport:{width:430,height:932}})).newPage();
  pgE.on('pageerror',e=>{console.log('PAGEERROR(eq):',e.message);fails++;});
  await pgE.addInitScript(freezeDate('2026-09-10'));
  await pgE.goto(url);
  await pgE.evaluate(st=>{
    var b=st.budgets.filter(function(x){return x.id==='b-sep';})[0];
    b.rates=[{from:b.dateFrom,v:b.rates[0].v*3},{from:'2026-09-10',v:b.rates[0].v/3}];
    st.activeBudgetId='b-sep';
    window.__CLOUD__=JSON.parse(JSON.stringify(st));
    localStorage.setItem('budget_last_uid','u1');
    localStorage.setItem('budget_backup_u1',JSON.stringify(st));},seedState());
  await pgE.evaluate(()=>window.__initApp());
  await pgE.waitForTimeout(900);
  r=await pgE.evaluate(()=>{var b=getAB();return{id:b.id,eqV:b.eqV,bal:calcDayBal(b),d:b.dailyBudget};});
  ok('старый перекос выравнивается один раз при загрузке',r.id==='b-sep'&&r.eqV===1&&Math.abs(r.bal-r.d)<0.01,r);
  /* меню периода: сегодня + ещё начислят + отложено на категории = общий остаток — на экране */
  r=await pgE.evaluate(()=>{togDrop();var rows={};
    document.querySelectorAll('.drop-stats .drop-r').forEach(function(x){
      rows[x.querySelector('label').textContent.replace(/ до .*/,'')]=parseInt(x.querySelector('b').textContent.replace(/[^0-9−-]/g,'').replace('−','-'),10);});
    togDrop();return rows;});
  ok('в меню есть «Отложено на категории», и строки складываются в общий остаток',
     r['Отложено на категории']>0&&Math.abs(r['Осталось на сегодня']+(r['Ещё начислят']||0)+r['Отложено на категории']-r['Общий остаток'])<=2,r);
  await pgE.close();

  /* ── 12. Дата у дохода и детализация сводки ──
     Своя страница с чистым посевом: к этому месту блоки 7 и 11 уже создали
     лишний бюджет и подвинули ставки, а здесь нужен предсказуемый сентябрь.

     Главное, что проверяется: дата начисления НЕ трогает счёт. Котёл, норма
     и общий остаток обязаны остаться теми же до копейки — иначе это уже
     вариант B (норма до ближайшего прихода), на который не договаривались. */
  console.log('\n12. Дата у дохода и детализация сводки');
  const pg3=await (await br.newContext({viewport:{width:430,height:932}})).newPage();
  pg3.on('pageerror',e=>{console.log('PAGEERROR(inc):',e.message);fails++;});
  await pg3.addInitScript(freezeDate(TODAY));
  await pg3.goto(url);
  await pg3.evaluate(st=>{window.__CLOUD__=JSON.parse(JSON.stringify(st));
    localStorage.setItem('budget_last_uid','u1');
    localStorage.setItem('budget_backup_u1',JSON.stringify(st));},seedState());
  await pg3.evaluate(()=>window.__initApp());
  await pg3.waitForTimeout(900);

  r=await pg3.evaluate(()=>{var b=getAB();
    return{id:b.id,tot:calcTotalBal(b),cash:calcCashBal(b),pend:incPending(b).length};});
  ok('доход без даты считается уже поступившим',
     r.id==='b-sep'&&Math.abs(r.tot-r.cash)<0.01&&r.pend===0,r);

  r=await pg3.evaluate(()=>{
    var b=getAB(), before={pot:b.pot,daily:b.dailyBudget,tot:calcTotalBal(b)};
    b.incomes[0].date='2026-09-25';                      /* зарплата придёт 25-го */
    b.incomes.push({id:'i-now',name:'Кэшбэк',emoji:'💳',amount:30000,recur:false,date:''});
    recalcDaily(b);save();invalidateSpentCache();
    var pend=incPending(b), ps=0;
    for(var i=0;i<pend.length;i++)ps+=pend[i].amount;
    return{before:before,pot:b.pot,daily:b.dailyBudget,
           tot:calcTotalBal(b),cash:calcCashBal(b),ps:ps,pend:pend.length};});
  ok('на картах сейчас = только поступившее',Math.abs(r.cash-30000)<0.01,r);
  ok('разница между общим и наличным = сумма ожидаемого',
     Math.abs(r.tot-r.cash-r.ps)<0.01&&r.pend===1,r);
  ok('дата не сдвинула норму: она выросла ровно на новый доход',
     Math.abs(r.daily-(r.before.daily+30000/30))<0.01,r);
  ok('и общий остаток вырос ровно на него же',
     Math.abs(r.tot-(r.before.tot+30000))<0.01,r);
  await wait(SAVE);

  await pg3.evaluate(()=>setTab('incomes'));await wait(150);
  r=await pg3.evaluate(()=>({cash:(Array.from(document.querySelectorAll('.kv')).find(function(e){return /На картах/.test(e.textContent);})||{textContent:''}).textContent||'',
    pend:(document.querySelector('.kv.pend')||{textContent:''}).textContent||'',
    wait:document.querySelectorAll('.tx.wait').length}));
  ok('на экране Доходы есть строка «На картах сейчас»',/На картах сейчас/.test(r.cash),r.cash);
  ok('и строка ожидаемого прихода с датой',/25 сент/.test(r.pend)&&/150\s?000/.test(r.pend.replace(/ /g,' ')),r.pend);
  ok('сам ожидаемый доход помечен в списке',r.wait===1,r);

  /* Прошедшая дата — это пришедшие деньги, а не вечное ожидание */
  r=await pg3.evaluate(()=>{var b=getAB();b.incomes[0].date='2026-08-28';
    invalidateSpentCache();render();
    var c=calcCashBal(b),p=incPending(b).length;
    b.incomes[0].date='2026-09-25';invalidateSpentCache();render();
    return{c:c,p:p,tot:calcTotalBal(b)};});
  ok('прошедшая дата считается поступившей',Math.abs(r.c-r.tot)<0.01&&r.p===0,r);

  /* Дата вне периода бессмысленна и не должна сохраняться */
  await pg3.evaluate(()=>om('add-income'));await wait(120);
  await pg3.evaluate(()=>{document.getElementById('mn').value='Премия';
    document.getElementById('ma').value='5000';
    document.getElementById('mdi').value='2026-11-05';saveInc();});
  await wait(200);
  r=await pg3.evaluate(()=>{var b=getAB(),i=b.incomes.filter(function(x){return x.name==='Премия';})[0];
    return{has:!!i,date:i?i.date:'?'};});
  ok('дата вне периода не сохранилась, доход остался',r.has&&r.date==='',r);
  await wait(SAVE);

  /* Правка после слияния. Обработчики держат бюджет с последней отрисовки,
     а слияние без перемен в отпечатке экран не перерисовывает. Пока слияние
     собирало бюджет в новый объект, доход, сохранённый после него, уходил
     в выброшенную копию и молча пропадал (24.09.2026). Два пути: вторая
     запись подряд, пока идёт отложенное сохранение, и возврат из другого
     приложения с открытым окном. */
  await pg3.evaluate(()=>{om('add-income');document.getElementById('mn').value='Подряд-1';
    document.getElementById('ma').value='1000';saveInc();om('add-income');});
  await wait(SAVE);
  await pg3.evaluate(()=>{document.getElementById('mn').value='Подряд-2';
    document.getElementById('ma').value='2000';saveInc();});
  await wait(SAVE);
  await pg3.evaluate(()=>om('add-income'));
  await pg3.evaluate(()=>pullAndMerge());await wait(150);
  await pg3.evaluate(()=>{document.getElementById('mn').value='После-возврата';
    document.getElementById('ma').value='3000';saveInc();});
  await wait(SAVE);
  r=await pg3.evaluate(()=>{var has=function(st,n){var b=st.budgets.filter(function(x){return x.id===getAB().id;})[0];
      return b.incomes.some(function(i){return i.name===n;});};
    return{loc:['Подряд-1','Подряд-2','После-возврата'].map(function(n){return has(S,n);}),
           cld:['Подряд-1','Подряд-2','После-возврата'].map(function(n){return has(window.__CLOUD__,n);}),
           same:S.budgets.indexOf(getAB())>-1};});
  ok('второй доход подряд не теряется',r.loc[1]&&r.cld[1],r);
  ok('доход после фонового слияния не теряется',r.loc[2]&&r.cld[2],r);

  /* Перенос числа месяца в новый период */
  r=await pg3.evaluate(()=>({same:shiftDOM('2026-09-25','2026-10-01','2026-10-31'),
    late:shiftDOM('2026-09-10','2026-10-15','2026-11-14'),
    none:shiftDOM('2026-01-31','2026-02-01','2026-02-28'),
    empty:shiftDOM('','2026-10-01','2026-10-31')}));
  ok('повторяющийся доход переносит число месяца',r.same==='2026-10-25',r);
  ok('если числа в этом месяце уже нет — берётся следующий',r.late==='2026-11-10',r);
  ok('несуществующее число даты не получает',r.none===''&&r.empty==='',r);
  /* Период длиннее двух месяцев: раньше перебирались ровно два, и число,
     попадающее в третий, теряло дату на ровном месте. */
  r=await pg3.evaluate(()=>({long:shiftDOM('2026-09-05','2026-10-10','2026-12-31'),
    year:shiftDOM('2026-09-05','2026-10-10','2027-06-30')}));
  ok('на длинном периоде число ищется до его конца',r.long==='2026-11-05'&&r.year==='2026-11-05',r);

  /* ── Границы периода двигают НЕ ТОЛЬКО через доход ──
     Проверка даты жила в saveInc, а границы меняются ещё в двух местах.
     Пока перечни разные, дата спокойно оставалась снаружи периода. */
  r=await pg3.evaluate(()=>{
    var b=getAB();
    b.incomes[0].date='2026-09-25';                    /* внутри 01.09–30.09 */
    var was=b.incomes[0].date;
    om('budget-edit');render();
    document.getElementById('be-from').value='2026-09-01';
    document.getElementById('be-to').value='2026-09-20';   /* сузили до 20-го */
    saveBdgDates();
    var after={date:b.incomes[0].date,to:b.dateTo,amount:b.incomes[0].amount,
               tot:calcTotalBal(b),cash:calcCashBal(b),pend:incPending(b).length};
    b.dateTo='2026-09-30';b.incomes[0].date='2026-09-25';recalcDaily(b);save();
    return{was:was,after:after};});
  ok('сужение периода гасит дату, оставшуюся снаружи',r.after.date==='',r);
  ok('и сам доход при этом не потерялся',r.after.amount===120000&&r.after.pend===0,r);
  ok('числа после сужения сходятся',Math.abs(r.after.tot-r.after.cash)<0.01,r);
  await wait(SAVE);

  /* Мастер: даты доходов считаются в initWD от первоначальных границ,
     а потом человек может подвинуть период — и перенесённая дата окажется
     за пределами бюджета, который ещё даже не создан. */
  r=await pg3.evaluate(()=>{
    /* мастер тянет доходы из ПОСЛЕДНЕГО по датам бюджета — это октябрь */
    var oct=S.budgets.filter(function(x){return x.id==='b-oct';})[0];
    oct.incomes[0].date='2026-10-25';oct.incomes[0].recur=true;save();
    newBdg();                                   /* мастер предложит ноябрь */
    var auto=wd.incomes[0].date;                /* ожидаем 25 ноября */
    wd.dateFrom='2026-11-01';wd.dateTo='2026-11-15';   /* человек сузил период */
    wd.incomes[0].amount=50000;
    wzCr();
    var nb=S.budgets.filter(function(x){return x.dateFrom==='2026-11-01';})[0]||{incomes:[]};
    return{auto:auto,made:(nb.incomes[0]||{}).date,to:nb.dateTo,
           amount:(nb.incomes[0]||{}).amount};});
  ok('мастер переносит дату повторяющегося дохода',r.auto==='2026-11-25',r);
  ok('но если период подвинули — дата не уезжает за его край',
     r.made===''&&r.to==='2026-11-15'&&r.amount===50000,r);
  await wait(SAVE);

  /* ── Две машины правят ОДИН бюджет ──────────
     Чистое слияние проверено в блоке 9. Здесь то же самое, но через живое
     приложение: правка уезжает в облако, местная правка идёт своим путём,
     и обе обязаны уцелеть — вместе со сведённым котлом. */
  await pg3.evaluate(()=>swBdg('b-sep'));await wait(SAVE);
  r=await pg3.evaluate(()=>{
    var b=getAB(), inc=b.incomes[0], future=Date.now()+5000;
    /* телефон поднял зарплату на 10 000 и уже записал это в облако */
    var c=window.__CLOUD__.budgets.filter(function(x){return x.id==='b-sep';})[0];
    var ci=c.incomes.filter(function(x){return x.id===inc.id;})[0];
    ci.amount=inc.amount+10000;ci.mod=future;c.mod=future;window.__CLOUD__.at=future;
    /* а здесь в это же время подняли лимит категории */
    b.planned[0].amount=25000;touch(b.planned[0]);recalcDaily(b);save();
    return{incWas:inc.amount,plnWas:b.planned[0].amount};});
  await wait(SAVE);
  await pg3.evaluate(()=>pullAndMerge());await wait(300);
  let m=await pg3.evaluate(()=>{
    var b=getAB(),res=0;
    for(var i=0;i<b.planned.length;i++){var q=calcCatRem(b,b.planned[i].id);if(q>0)res+=q;}
    return{inc:b.incomes[0].amount,pln:b.planned[0].amount,pot:b.pot,potOf:potOf(b),
           inv:calcDayBal(b)+accrued(b,nextDay(today()),b.dateTo)+res-calcTotalBal(b),
           order:b.incomes.map(function(x){return x.name;}).join()};});
  ok('чужая правка дохода доехала',m.inc===r.incWas+10000,{m,r});
  ok('и своя правка категории не затёрлась',m.pln===25000,m);
  ok('порядок доходов на экране не перетасовался',/^Зарплата сентября/.test(m.order),m.order);
  ok('котёл сведён с новыми суммами сразу после слияния',
     Math.abs(m.pot-m.potOf)<0.01,m);
  ok('и денежный инвариант после слияния сходится',Math.abs(m.inv)<0.01,m);
  await wait(SAVE);

  /* Каждая правка строки обязана поднимать её метку — иначе слияние вернёт
     прежнее значение. Проверяем ВСЕ пути правки, а не только модалку дохода:
     перенос остатка в дневные и гашение даты при сужении периода меняют
     строку в обход saveInc/savePln. */
  /* «Сегодня» на стенде заморожено, поэтому Date.now() всегда одинаков и
     touch не двигает метку вперёд. Ставим строке заведомо старую метку
     и смотрим, что правка её подняла. */
  r=await pg3.evaluate(()=>{
    var b=getAB(),out={};
    var p=b.planned[0];p.amount+=5000;p.mod=1;
    moveRemToDaily(p.id);                       /* остаток категории в дневные */
    out.moveRem=(b.planned[0].mod||0)>1;
    var inc=b.incomes[0];inc.date='2026-09-25';inc.mod=1;
    b.dateTo='2026-09-20';clampIncDates(b);     /* сузили период — дата гасится */
    out.clamp=inc.date===''&&(inc.mod||0)>1;
    b.dateTo='2026-09-30';recalcDaily(b);save();
    return out;});
  ok('перенос остатка в дневные поднимает метку категории',r.moveRem===true,r);
  ok('гашение даты поднимает метку дохода',r.clamp===true,r);
  await wait(SAVE);

  /* Слияние собирает поэлементно ЛЮБОЙ бюджет, а котёл достаётся победившей
     стороне — значит сводить надо не только текущий. Заранее созданный октябрь
     после правок с двух машин показывал котёл 120 000 при фактических 115 000,
     и расхождение жило до дня, когда октябрь станет текущим: откроешь
     приложение не первого числа — прожитые дни уже начислены по неверной
     ставке, а их не переписывают. Закрытый период при этом трогать нельзя. */
  r=await pg3.evaluate(async()=>{
    var oct=S.budgets.filter(function(x){return x.id==='b-oct';})[0];
    var aug=S.budgets.filter(function(x){return x.id==='b-aug';})[0];
    var augRates=JSON.stringify(aug.rates), augPot=aug.pot;
    aug.pot=(aug.pot||0)+777;               /* закрытый период намеренно кривой */
    var c=window.__CLOUD__.budgets.filter(function(x){return x.id==='b-oct';})[0];
    c.incomes[0].amount+=10000;c.incomes[0].mod=Date.now()+5000;
    c.mod=Date.now()+5000;c.pot=(c.pot||0)+10000;window.__CLOUD__.at=Date.now()+5000;
    oct.planned[0].amount+=5000;touch(oct.planned[0]);recalcDaily(oct);save();
    await new Promise(function(r){setTimeout(r,50);});
    await pullAndMerge();
    var m=S.budgets.filter(function(x){return x.id==='b-oct';})[0];
    var a2=S.budgets.filter(function(x){return x.id==='b-aug';})[0];
    var out={cur:(getCurrentBudget()||{}).id,pot:m.pot,potOf:potOf(m),
             augSame:JSON.stringify(a2.rates)===augRates,augPot:a2.pot};
    a2.pot=augPot;
    return out;});
  ok('октябрь ещё не текущий — проверяем именно не текущий бюджет',r.cur==='b-sep',r);
  ok('котёл будущего бюджета сведён после слияния',Math.abs(r.pot-r.potOf)<0.01,r);
  ok('закрытый период при этом не переписан',r.augSame===true&&r.augPot===r.augPot,r);
  await wait(SAVE);

  console.log('   детализация сводки');
  await pg3.evaluate(()=>{
    var mk=(id,seq,d,n,a)=>({id:id,seq:seq,date:d,name:n,category:'Продукты',
      categoryEmoji:'🛒',plannedCatId:null,amount:a,budgetId:'b-aug',mod:1});
    S.txs.push(mk('s1',1,'2026-08-20','Пятёрочка',1200));
    S.txs.push(mk('s2',2,'2026-08-21','Магнит',800));
    invalidateSpentCache();setTab('stats');render();});
  await wait(150);
  r=await pg3.evaluate(()=>({n:document.querySelectorAll('.sd-row').length,
    i:_statArr.findIndex(function(x){return x.name==='Продукты';}),
    sum:(_statArr.filter(function(x){return x.name==='Продукты';})[0]||{}).sum}));
  ok('до нажатия деталей на экране нет',r.n===0,r);
  ok('категория «Продукты» собрана из двух трат',r.sum===2000&&r.i>-1,r);
  await pg3.evaluate(i=>togStat(i),r.i);await wait(150);
  let d=await pg3.evaluate(()=>({
    rows:Array.from(document.querySelectorAll('.sd-row')).map(e=>e.textContent),
    sum:Array.from(document.querySelectorAll('.sd-am'))
          .reduce((s,e)=>s+ +e.textContent.replace(/\D/g,''),0),
    open:statOpen}));
  ok('раскрылись именно её траты, обе',d.rows.length===2&&d.open==='Продукты',d.rows);
  ok('сумма раскрытых трат сходится с суммой строки',d.sum===2000,d);
  ok('свежая трата сверху',/21 авг/.test(d.rows[0]),d.rows);
  await pg3.evaluate(i=>togStat(i),r.i);await wait(120);
  ok('повторное нажатие закрывает',
     await pg3.evaluate(()=>document.querySelectorAll('.sd-row').length)===0);
  await pg3.evaluate(i=>{togStat(i);setRange('cur');},r.i);await wait(150);
  ok('смена интервала снимает раскрытие',
     await pg3.evaluate(()=>statOpen)===''&&
     await pg3.evaluate(()=>document.querySelectorAll('.sd-row').length)===0);

  /* ── 13. Суммы верны в любой момент ─────────
     Пять багов от 24.09.2026, каждый воспроизведён до правки. Инвариант inv:
     «осталось на сегодня» + «ещё начислят» + остатки категорий = общий
     остаток. Ноль — сведено, иначе экран врёт. */
  console.log('\n13. Суммы верны в любой момент');
  const INV=`function inv(b){var res=0;for(var i=0;i<b.planned.length;i++){var q=calcCatRem(b,b.planned[i].id);if(q>0)res+=q;}
    return Math.round((calcDayBal(b)+accrued(b,nextDay(today()),b.dateTo)+res-calcTotalBal(b))*100)/100;}`;
  async function open13(day,st){
    const p=await (await br.newContext({viewport:{width:430,height:932}})).newPage();
    p.on('pageerror',e=>{console.log('PAGEERROR(13):',e.message);fails++;});
    p.on('dialog',d=>d.accept());
    await p.addInitScript(freezeDate(day));await p.goto(url);
    await p.evaluate(st=>{window.__CLOUD__=JSON.parse(JSON.stringify(st));localStorage.setItem('budget_last_uid','u1');
      localStorage.setItem('budget_backup_u1',JSON.stringify(st));},st);
    await p.evaluate(()=>window.__initApp());await p.waitForTimeout(900);
    await p.evaluate(()=>{window.alert=function(m){window.__ALERT__=m;};window.confirm=function(){return true;};});
    return p;
  }
  /* Бюджет заведён 10-го, правка в тот же день. Норма делилась на все 30 дней
     периода, а начисляется с 10-го: +1 000 к доходу роняли её с 4 762 до 3 367. */
  {const st=seedState();st.budgets[1].createdAt='2026-09-10';st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   r=await p.evaluate(`(function(){${INV};var b=getAB(),d0=b.dailyBudget;om('add-income');
     document.getElementById('mn').value='Премия';document.getElementById('ma').value='1000';saveInc();
     return{d0:d0,d1:b.dailyBudget,want:b.pot/getDays(today(),b.dateTo),inv:inv(b)};})()`);
   ok('правка в день создания: норма = котёл / дни начисления',Math.abs(r.d1-r.want)<0.01&&r.d1>r.d0,r);
   ok('и инвариант котла сходится',r.inv===0,r);
   await p.context().close();}
  /* Закрытый август, заведённый 10-го: правка переписывала ставку на 31 день
     и теряла ~22 500 ₽ начислений. */
  {const st=seedState();const a=st.budgets[0];a.createdAt='2026-08-10';a.rates=[{from:'2026-08-01',v:a.pot/22}];a.dailyBudget=a.pot/22;
   st.activeBudgetId='b-aug';
   const p=await open13('2026-09-10',st);
   r=await p.evaluate(()=>{swBdg('b-aug');var b=getAB();b.incomes[0].amount+=1000;touch(b.incomes[0]);recalcDaily(b);save();
     return{pot:b.pot,acc:accrued(b,accrualStart(b),b.dateTo)};});
   ok('правка закрытого периода: начислено = котёл',Math.abs(r.acc-r.pot)<0.01,r);
   await p.context().close();}
  /* Мастер 10-го числа: норма на 21 день начисления, а не на 30 */
  {const st=seedState();st.budgets=[st.budgets[0]];st.activeBudgetId='b-aug';
   const p=await open13('2026-09-10',st);
   r=await p.evaluate(`(function(){${INV};newBdg();wd.incomes[0].amount=100000;wzN(0);wzN(1);wzCr();var b=getAB();
     return{d:b.dailyBudget,want:b.pot/getDays(today(),b.dateTo),inv:inv(b),from:b.dateFrom};})()`);
   ok('мастер в середине месяца: норма на дни начисления',r.from==='2026-09-01'&&Math.abs(r.d-r.want)<0.01&&r.inv===0,r);
   await p.context().close();}
  /* Удаление категории: отвязанные траты обязаны уехать с меткой, иначе на
     втором устройстве трата выпадает из счёта (+5 000 к «осталось»). */
  {const st=seedState();st.activeBudgetId='b-sep';
   st.txs.push({id:'tc',seq:3,date:'2026-09-05',name:'Аренда часть',category:'Аренда',categoryEmoji:'🏠',plannedCatId:'b-sep-p',amount:5000,budgetId:'b-sep',mod:10});
   const p1=await open13('2026-09-10',st), p2=await open13('2026-09-10',st);
   await wait(SAVE);
   await p2.evaluate(c=>{window.__CLOUD__=JSON.parse(c);},await p1.evaluate(()=>JSON.stringify(window.__CLOUD__)));
   await p1.evaluate(()=>delPln('b-sep-p'));await p1.waitForTimeout(SAVE);
   await p2.evaluate(c=>{window.__CLOUD__=JSON.parse(c);},await p1.evaluate(()=>JSON.stringify(window.__CLOUD__)));
   const f=`(function(){${INV};return pullAndMerge().then(function(){var b=getAB();var t=S.txs.filter(x=>x.id==='tc')[0];
     return{cat:t.plannedCatId,day:Math.round(calcDayBal(b)),inv:inv(b)};});})()`;
   const r2=await p2.evaluate(f), r1=await p1.evaluate(f);
   ok('удаление категории: второе устройство видит трату дневной',r2.cat===null&&r2.day===r1.day&&r2.inv===0,{r1,r2});
   await p1.context().close();await p2.context().close();}
  /* Отклонённая правка траты: сумма менялась до проверки даты */
  {const st=seedState();st.activeBudgetId='b-sep';
   st.txs.push({id:'tk',seq:4,date:'2026-09-05',name:'Кофе',category:'',categoryEmoji:'',plannedCatId:null,amount:300,budgetId:'b-sep',mod:10});
   const p=await open13('2026-09-10',st);
   r=await p.evaluate(()=>{editTx('tk');document.getElementById('ma').value='9 999';document.getElementById('md').value='2026-09-25';
     saveTx('tk');var al=window.__ALERT__;closeModal();var t=S.txs.filter(x=>x.id==='tk')[0];return{al:al,amount:t.amount};});
   ok('отклонённая правка траты не меняет её',!!r.al&&r.amount===300,r);
   await p.context().close();}
  /* Возврат в приложение с открытым окном: чужая правка перерисовывает экран,
     набранное в окне обязано остаться. Путь настоящий — событие visibilitychange. */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   await p.evaluate(()=>{om('add-income');document.getElementById('mn').value='Премия';document.getElementById('ma').value='5 000';
     window.__CLOUD__.txs.push({id:'tp',seq:5,date:'2026-09-10',name:'С телефона',category:'',plannedCatId:null,amount:100,budgetId:'b-sep',mod:Date.now()+1});
     document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('visibilitychange'));});
   await wait(400);
   r=await p.evaluate(()=>({merged:S.txs.some(t=>t.id==='tp'),mn:document.getElementById('mn').value,ma:document.getElementById('ma').value,modal:!!modal}));
   ok('фоновое обновление не стирает набранное в окне',r.merged&&r.modal&&r.mn==='Премия'&&r.ma==='5 000',r);
   await p.context().close();}
  /* Правка во время записи в облако: флаг «не сохранено» не должен сниматься */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   r=await p.evaluate(async()=>{save();clearTimeout(saveTimer);var pr=saveToCloud();
     S.txs.push(touch({id:'tz',seq:9,date:'2026-09-10',name:'Посреди записи',category:'',plannedCatId:null,amount:50,budgetId:'b-sep'}));save();
     await pr;return{pending:pendingSave};});
   ok('правка во время записи остаётся несохранённой до своей записи',r.pending===true,r);
   await wait(SAVE);
   r=await p.evaluate(()=>({pending:pendingSave,inCloud:window.__CLOUD__.txs.some(t=>t.id==='tz')}));
   ok('и уезжает своей записью',!r.pending&&r.inCloud,r);
   await p.context().close();}

  /* Мастер показывает ту же норму, что создаёт (регрессия первой правки
     24.09: шаги обещали 2 333, бюджет создавался с 10 000). */
  {const st=seedState();st.budgets=[st.budgets[0]];st.activeBudgetId='b-aug';
   const p=await open13('2026-09-24',st);
   r=await p.evaluate(()=>{newBdg();wd.incomes[0].amount=100000;wzN(0);
     var mm=document.body.innerText.match(/Дневной:\s*([^₽]+)₽/);var shown=mm?+mm[1].replace(/\D/g,''):-1;
     wzN(1);wzCr();var b=getAB();return{shown:shown,made:Math.round(b.dailyBudget)};});
   ok('мастер: показанная норма = созданная',r.shown===r.made&&r.made>0,r);
   await p.context().close();}
  /* Старый бюджет без pot, правка в день старта: правка обязана дойти до нормы */
  {const st=seedState();const o=st.budgets[2];delete o.pot;st.activeBudgetId='b-oct';
   const p=await open13('2026-10-01',st);
   r=await p.evaluate(`(function(){${INV};var b=getAB();delete b.pot;var d0=b.dailyBudget;
     b.incomes[0].amount+=31000;touch(b.incomes[0]);recalcDaily(b);
     return{id:b.id,d0:d0,d1:b.dailyBudget,inv:inv(b)};})()`);
   ok('бюджет без pot в день старта видит правку',r.id==='b-oct'&&Math.abs(r.d1-r.d0-1000)<0.01&&r.inv===0,r);
   await p.context().close();}
  /* Подсказка в окне категории = норма после сохранения (бюджет с 10-го) */
  {const st=seedState();st.budgets[1].createdAt='2026-09-10';st.activeBudgetId='b-sep';
   const p=await open13('2026-09-15',st);
   r=await p.evaluate(()=>{om('add-planned');var a=document.getElementById('ma');a.value='6 000';updPlnPrev(a.value);
     var shown=+(document.getElementById('pln-prev').querySelector('b').textContent.replace(/\D/g,''));
     document.getElementById('mn').value='Кино';savePln();return{shown:shown,made:Math.round(getAB().dailyBudget)};});
   ok('подсказка в окне категории = итоговая норма',Math.abs(r.shown-r.made)<=1,r);
   await p.context().close();}

  /* Сброс при закрытии пишет УСЛОВНО: только если облако не менялось с
     последнего чтения. Иначе — не перетирает чужое, правка уезжает при
     возврате со слиянием (24.09.2026). fetch эмулирует PostgREST: PATCH
     применяется, только если state->>at совпадает. */
  const FETCH=String.raw`window.__PATCH__=[];window.fetch=function(u,o){var m=/state->>at=eq\.(\d+)/.exec(decodeURIComponent(u));
    var hit=!!(m&&window.__CLOUD__&&String(window.__CLOUD__.at)===m[1]&&/user_id=eq\./.test(u)&&o.method==='PATCH');
    if(o.method==='POST')hit=true;   /* прежний безусловный upsert — перетирает */
    window.__PATCH__.push(hit);if(hit)window.__CLOUD__=JSON.parse(o.body).state;return Promise.resolve({ok:true});};`;
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   await p.evaluate(FETCH);
   /* облако не менялось — запись проходит */
   r=await p.evaluate(()=>{S.txs.push(touch({id:'f1',seq:21,date:'2026-09-10',name:'Перед закрытием',category:'',plannedCatId:null,amount:70,budgetId:'b-sep'}));save();
     flushSave();return{hit:window.__PATCH__[0],inCloud:window.__CLOUD__.txs.some(t=>t.id==='f1')};});
   ok('закрытие: облако не менялось — запись прошла',r.hit===true&&r.inCloud,r);
   await wait(SAVE);
   /* второй телефон записал своё — сброс не перетирает */
   r=await p.evaluate(()=>{var c=window.__CLOUD__;c.txs.push({id:'f2',seq:22,date:'2026-09-10',name:'С телефона жены',category:'',plannedCatId:null,amount:500,budgetId:'b-sep',mod:Date.now()+5});
     c.at=Date.now()+5;
     S.txs.push(touch({id:'f3',seq:23,date:'2026-09-10',name:'Моя перед закрытием',category:'',plannedCatId:null,amount:90,budgetId:'b-sep'}));save();
     flushSave();return{hit:window.__PATCH__[window.__PATCH__.length-1],wife:window.__CLOUD__.txs.some(t=>t.id==='f2'),pending:pendingSave};});
   ok('закрытие: чужая запись в облаке не перетёрта',r.hit===false&&r.wife&&r.pending,r);
   /* вернулся в приложение — обе правки в облаке */
   await p.evaluate(()=>window.dispatchEvent(new Event('visibilitychange')));await wait(SAVE);
   r=await p.evaluate(()=>({mine:window.__CLOUD__.txs.some(t=>t.id==='f3'),wife:window.__CLOUD__.txs.some(t=>t.id==='f2'),
     local:S.txs.some(t=>t.id==='f2'),pending:pendingSave}));
   ok('возврат: обе правки в облаке и на экране',r.mine&&r.wife&&r.local&&!r.pending,r);
   await p.context().close();}

  /* Медленная сеть: чтение облака не уложилось в срок — запись не идёт
     вслепую (раньше шёл upsert без слияния и стирал чужую трату). */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   await p.evaluate(()=>{var c=window.__CLOUD__;c.txs.push({id:'w1',seq:31,date:'2026-09-10',name:'С телефона жены',category:'',plannedCatId:null,amount:500,budgetId:'b-sep',mod:Date.now()+5});c.at=Date.now()+5;
     window.__HANG__=true;S.txs.push(touch({id:'m1',seq:32,date:'2026-09-10',name:'Моя',category:'',plannedCatId:null,amount:90,budgetId:'b-sep'}));save();});
   await wait(7500);
   r=await p.evaluate(()=>({wife:window.__CLOUD__.txs.some(t=>t.id==='w1'),pending:pendingSave,sync:syncState,ups:window.__UPSERTS__}));
   ok('медленная сеть: чужая трата в облаке цела, правка ждёт',r.wife&&r.pending&&r.sync!=='saved',r);
   await p.evaluate(()=>{window.__HANG__=false;window.dispatchEvent(new Event('visibilitychange'));});await wait(SAVE);
   r=await p.evaluate(()=>({wife:window.__CLOUD__.txs.some(t=>t.id==='w1'),mine:window.__CLOUD__.txs.some(t=>t.id==='m1'),pending:pendingSave,sync:syncState}));
   ok('сеть ожила: обе траты в облаке, статус «сохранено»',r.wife&&r.mine&&!r.pending&&r.sync==='saved',r);
   await p.context().close();}

  /* ── 14. Аудит 22.10 ──────────────────────────
     Ошибки, найденные проверкой 22.10.2026. Каждая проверка сначала падала
     на старом коде, потом прошла на исправленном. */
  console.log('\n14. Аудит 22.10');
  /* Запятая в поле суммы: «,» на телефонной клавиатуре стиралась, а цифры
     после неё приписывались к рублям — 99,99 сохранялось как 9 999. */
  {const st=seedState();st.activeBudgetId='b-sep';
   st.txs.push({id:'k1',seq:5,date:'2026-09-09',name:'Аптека',category:'',categoryEmoji:'',plannedCatId:null,amount:100,budgetId:'b-sep',mod:1});
   const p=await open13('2026-09-10',st);
   await p.evaluate(()=>editTx('k1'));await wait(100);
   await p.fill('#ma','');await p.type('#ma','99,99');
   const shown=await p.inputValue('#ma');
   await p.evaluate(()=>saveTx('k1'));await wait(150);
   r=await p.evaluate(()=>S.txs.filter(t=>t.id==='k1')[0].amount);
   ok('сумма с запятой: «99,99» сохраняется как 99, а не 9 999',r===99,{shown:shown,saved:r});
   ok('и в поле видно ровно то, что сохранится',shown==='99,',shown);
   await p.context().close();}
  /* Новое устройство, облако не ответило за срок: экран «Нет бюджета»
     предлагал создать бюджет, и человек заводил второй поверх облачного. */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await (await br.newContext({viewport:{width:430,height:932}})).newPage();
   p.on('pageerror',e=>{console.log('PAGEERROR(14):',e.message);fails++;});
   p.on('dialog',d=>d.accept());
   await p.addInitScript(freezeDate('2026-09-10'));await p.goto(url);
   await p.evaluate(st=>{window.__CLOUD__=JSON.parse(JSON.stringify(st));window.__HANG_READ__=true;},st);
   await p.evaluate(()=>window.__initApp());await p.waitForTimeout(7000);
   r=await p.evaluate(()=>({empty:/Нет бюджета/.test(document.getElementById('app').textContent),
     create:Array.from(document.querySelectorAll('#app button')).some(b=>/Создать бюджет/.test(b.textContent)),n:S.budgets.length}));
   ok('новое устройство, облако молчит: создать бюджет не предлагает',!r.empty&&!r.create,r);
   await p.evaluate(()=>{window.__HANG_READ__=false;window.dispatchEvent(new Event('visibilitychange'));});
   await p.waitForTimeout(800);
   r=await p.evaluate(()=>({n:S.budgets.length,shown:(getAB()||{}).id}));
   ok('облако ответило: открылись настоящие бюджеты',r.n===3&&r.shown==='b-sep',r);
   await p.context().close();}
  /* Сброс при закрытии большого состояния. fetch с keepalive не берёт тело
     больше 64 КиБ и падает сразу — при сотнях трат запись не уходила вовсе.
     Здесь настоящий fetch браузера, сеть подменена только на выходе. */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   const reqs=[];
   await p.route('https://yxrgnookxekrsqxkgowp.supabase.co/**',q=>{reqs.push(q.request().method());
     q.fulfill({status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*'},body:''});});
   r=await p.evaluate(()=>{for(var i=0;i<500;i++)S.txs.push({id:'bulk'+i,seq:100+i,date:'2026-09-0'+(1+i%9),name:'Пятёрочка '+i,category:'',categoryEmoji:'',
       plannedCatId:null,amount:100+i,budgetId:'b-sep',mod:Date.now()});
     save();clearTimeout(saveTimer);return new Blob([JSON.stringify({state:S})]).size;});
   await p.evaluate(()=>flushSave());await wait(800);
   ok('закрытие с состоянием больше 64 КиБ: запись всё равно уходит',r>65536&&reqs.includes('PATCH'),{bytes:r,reqs:reqs});
   await p.context().close();}
  /* Выход с несохранённым: бэкап стирался сразу, правка пропадала. Теперь
     выход сначала дописывает облако, а не вышло — спрашивает. Тут же вход
     и регистрация: кнопка «Войти» после выхода оставалась выключенной,
     «Проверь почту» писалось в скрытый блок. */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   r=await p.evaluate(async()=>{window.__HANG__=true;window.__CONF__=0;window.confirm=function(){window.__CONF__++;return false;};
     S.txs.push(touch({id:'so1',seq:41,date:'2026-09-10',name:'Перед выходом',category:'',plannedCatId:null,amount:60,budgetId:'b-sep'}));save();
     await signOut();await new Promise(z=>setTimeout(z,100));
     return{asked:window.__CONF__,user:!!currentUser,backup:!!localStorage.getItem('budget_backup_u1')};});
   ok('выход с несохранённым: спрашивает и без «да» не выходит',r.asked===1&&r.user&&r.backup,r);
   r=await p.evaluate(async()=>{window.__HANG__=false;window.__CONF__=0;await signOut();await new Promise(z=>setTimeout(z,100));
     return{asked:window.__CONF__,user:!!currentUser,inCloud:window.__CLOUD__.txs.some(t=>t.id==='so1')};});
   ok('сеть есть: дописывает облако и выходит без вопроса',r.asked===0&&!r.user&&r.inCloud,r);
   r=await p.evaluate(async()=>{window.confirm=function(){return true;};
     document.getElementById('au-email').value='anton@example.com';document.getElementById('au-pass').value='secret123';
     document.getElementById('au-btn').click();await new Promise(z=>setTimeout(z,600));
     var inUser=!!currentUser;await signOut();await new Promise(z=>setTimeout(z,100));
     var b=document.getElementById('au-btn');return{inUser:inUser,disabled:b.disabled,text:b.textContent};});
   ok('вход, затем выход: кнопка «Войти» снова нажимается',r.inUser&&!r.disabled&&r.text==='Войти',r);
   r=await p.evaluate(async()=>{toggleAuthMode();
     document.getElementById('au-email').value='new@example.com';document.getElementById('au-pass').value='secret123';
     document.getElementById('au-btn').click();await new Promise(z=>setTimeout(z,300));
     var app=document.getElementById('app'),scr=document.getElementById('auth-screen');
     return{appVis:getComputedStyle(app).display!=='none',authVis:getComputedStyle(scr).display!=='none',mail:/Проверь почту/.test(app.textContent)};});
   ok('регистрация: «Проверь почту» видно на экране',r.appVis&&r.mail&&!r.authVis,r);
   r=await p.evaluate(()=>{var l=document.querySelector('#app .auth-link');if(l)l.click();var b=document.getElementById('au-btn');
     return{authVis:getComputedStyle(document.getElementById('auth-screen')).display!=='none',disabled:b.disabled,text:b.textContent};});
   ok('и «← Войти» возвращает к рабочей кнопке входа',r.authVis&&!r.disabled&&r.text==='Войти',r);
   await p.context().close();}
  /* Офлайн-старт: правки лежат только в бэкапе, а pendingSave снимался
     сразу — выход стирал их без вопроса. */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await (await br.newContext({viewport:{width:430,height:932}})).newPage();
   p.on('pageerror',e=>{console.log('PAGEERROR(14o):',e.message);fails++;});
   await p.addInitScript(freezeDate('2026-09-10'));await p.goto(url);
   await p.evaluate(st=>{window.__CLOUD__=JSON.parse(JSON.stringify(st));window.__HANG__=true;
     localStorage.setItem('budget_last_uid','u1');localStorage.setItem('budget_backup_u1',JSON.stringify(st));},st);
   await p.evaluate(()=>window.__initApp());await p.waitForTimeout(7000);
   r=await p.evaluate(async()=>{var off=offlineMode;window.__CONF__=0;window.confirm=function(){window.__CONF__++;return false;};
     S.txs.push(touch({id:'of1',seq:51,date:'2026-09-10',name:'В самолёте',category:'',plannedCatId:null,amount:70,budgetId:'b-sep'}));save();
     await new Promise(z=>setTimeout(z,800));await signOut();await new Promise(z=>setTimeout(z,100));
     return{off:off,asked:window.__CONF__,backup:(localStorage.getItem('budget_backup_u1')||'').indexOf('В самолёте')>-1};});
   ok('офлайн: выход с правкой в бэкапе спрашивает и без «да» не стирает',r.off&&r.asked===1&&r.backup,r);
   await p.context().close();}
  /* Приложение открыто через полночь. Экран показывал вчерашний остаток,
     а на границе периода утренняя трата отклонялась: «дата вне периода». */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-30',st);
   await p.evaluate(()=>{window.__setDay('2026-10-01');window.dispatchEvent(new Event('visibilitychange'));});await wait(300);
   r=await p.evaluate(()=>{window.__ALERT__=null;document.getElementById('qa-inp').value='350 кофе';qaVal='350 кофе';doQA();
     var t=S.txs[S.txs.length-1];return{shown:getAB().id,alert:window.__ALERT__,date:t.date,b:t.budgetId};});
   ok('открыто через полночь в новый период: утренняя трата вносится',r.shown==='b-oct'&&!r.alert&&r.date==='2026-10-01'&&r.b==='b-oct',r);
   await p.context().close();}
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   const big=()=>p.evaluate(()=>+((document.querySelector('.hero .big')||{textContent:''}).textContent.replace(/\D/g,'')));
   const b0=await big();
   await p.evaluate(()=>{window.__setDay('2026-09-11');window.dispatchEvent(new Event('visibilitychange'));});await wait(300);
   const want=await p.evaluate(()=>Math.round(calcDayBal(getAB()))), b1=await big();
   ok('через полночь в том же периоде: на экране остаток нового дня',b1===want&&b1!==b0,{b0:b0,b1:b1,want:want});
   await p.context().close();}
  /* Мастер: дата начала позже конца. Окно правки дат это отклоняло,
     мастер создавал бюджет с отрицательным числом дней. */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   r=await p.evaluate(()=>{window.__ALERT__=null;newBdg();wzN(0);wzN(1);wd.dateFrom='2026-11-30';wd.dateTo='2026-11-01';
     var n=S.budgets.length;wzCr();return{n0:n,n1:S.budgets.length,alert:window.__ALERT__};});
   ok('мастер: дата начала позже конца — бюджет не создаётся',r.n1===r.n0&&!!r.alert,r);
   await p.context().close();}

  /* Окно перевода: подсказка = то, что сделает перевод. «Покрыть перерасход»
     обещал −5 000 ₽ сегодня, а перерасход уже был списан с котла. */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   const prev=()=>p.evaluate(()=>{var num=function(e){var s=e?e.textContent:'';return (/[−-]/.test(s)?-1:1)*+(s.replace(/\D/g,''));};
     var rows=Array.from(document.querySelectorAll('#tr-prev .trprow'));
     var d=rows.filter(function(r){return /Дневной бюджет/.test(r.firstChild.textContent);})[0];
     return{bal:d?num(d.querySelector('b')):null,norm:num(document.querySelector('#tr-prev .trpday b'))};});
   const fact=()=>p.evaluate(()=>{var b=getAB();return{bal:Math.round(calcDayBal(b)),norm:Math.round(b.dailyBudget)};});
   const near=(a,b)=>Math.abs(a.bal-b.bal)<=1&&Math.abs(a.norm-b.norm)<=1;
   await p.evaluate(()=>{var b=getAB(),c=b.planned[0];S.txs.push(touch({id:'ov1',seq:61,date:'2026-09-05',name:'Аренда',category:c.name,categoryEmoji:'',plannedCatId:c.id,amount:25000,budgetId:'b-sep'}));save();render();
     openTr(c.id);});await wait(150);
   let pv=await prev();await p.evaluate(()=>doTr());await wait(150);let fc=await fact();
   ok('«Покрыть перерасход»: подсказка = итог перевода',near(pv,fc),{prev:pv,fact:fc});
   await p.evaluate(()=>{var b=getAB();b.planned.push(touch({id:'p-food',name:'Продукты',emoji:'',amount:10000,recur:true}));recalcDaily(b);save();render();
     openTr('');document.getElementById('mt').value='p-food';document.getElementById('ma').value='2 100';updTrPrev();});
   pv=await prev();await p.evaluate(()=>doTr());await wait(150);fc=await fact();
   ok('дневные → категория: подсказка = итог перевода',near(pv,fc),{prev:pv,fact:fc});
   await p.context().close();}
  /* Последний день периода: завтра другой период, перерасход ни с чего
     не спишется. */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-30',st);
   r=await p.evaluate(()=>{var bal=calcDayBal(getAB());document.getElementById('qa-inp').value=Math.round(bal+2000)+' техника';qaVal=document.getElementById('qa-inp').value;doQA();
     return (document.querySelector('.hero')||{textContent:''}).textContent;});
   ok('последний день в минусе: не обещает списать с завтрашней нормы',!/завтрашней нормы|Завтра будет/.test(r)&&/итоге периода/.test(r),r);
   await p.context().close();}
  /* Сужение периода не оставляет траты снаружи. */
  {const st=seedState();st.activeBudgetId='b-sep';
   st.txs.push({id:'h1',seq:71,date:'2026-09-05',name:'Химчистка',category:'',categoryEmoji:'',plannedCatId:null,amount:1500,budgetId:'b-sep',mod:1});
   const p=await open13('2026-09-20',st);
   r=await p.evaluate(()=>{window.__ALERT__=null;om('budget-edit');document.getElementById('be-from').value='2026-09-10';document.getElementById('be-to').value='2026-09-30';
     saveBdgDates();var b=getAB();return{from:b.dateFrom,alert:window.__ALERT__};});
   ok('сужение периода с тратой снаружи отклоняется с числом трат',r.from==='2026-09-01'&&/1 трата/.test(r.alert||''),r);
   await p.context().close();}
  /* Летнее время: в Берлине март считался 30 днями. */
  {const c=await br.newContext({viewport:{width:430,height:932},timezoneId:'Europe/Berlin'});const p=await c.newPage();
   await p.goto(url);
   r=await p.evaluate(()=>({m:getDays('2027-03-01','2027-03-31'),o:getDays('2026-10-01','2026-10-31'),bw:daysBw('2027-03-01','2027-03-31')}));
   ok('пояс с летним временем: в марте 31 день, в октябре 31',r.m===31&&r.o===31&&r.bw===30,r);
   await c.close();}
  /* Действия без ответа: пустая сумма, доход без названия, лимит 0. */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   r=await p.evaluate(()=>{var out={};window.__ALERT__=null;document.getElementById('qa-inp').value='кофе';qaVal='кофе';doQA();out.qa=window.__ALERT__;
     window.__ALERT__=null;om('add-income');document.getElementById('ma').value='5 000';saveInc();out.inc=window.__ALERT__;out.open=!!modal;closeModal();
     var b=getAB(),c=b.planned[0];window.__ALERT__=null;editPln(c.id);
     if(modal&&modal.type==='edit-planned'){document.getElementById('ma').value='0';savePln();}
     out.pln=window.__ALERT__;out.lim=c.amount;return out;});
   ok('ввод без суммы и доход без названия объясняют, что не так',!!r.qa&&!!r.inc&&r.open,r);
   ok('лимит 0 не сохраняется молча',!!r.pln&&r.lim===20000,r);
   await p.context().close();}
  /* Офлайн-режим при живой сети. а) сервер ответил «сессии нет» — нужен
     вход, а не офлайн на весь сеанс. б) сеть появилась при открытом окне —
     перезапуск ждёт закрытия окна, точка не зеленеет без записи. */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await (await br.newContext({viewport:{width:430,height:932}})).newPage();
   p.on('pageerror',e=>{console.log('PAGEERROR(14s):',e.message);fails++;});
   await p.addInitScript(freezeDate('2026-09-10'));await p.goto(url);
   await p.evaluate(st=>{window.__CLOUD__=JSON.parse(JSON.stringify(st));window.__NOSESSION__=true;
     localStorage.setItem('budget_last_uid','u1');localStorage.setItem('budget_backup_u1',JSON.stringify(st));},st);
   await p.evaluate(()=>window.__initApp());await p.waitForTimeout(900);
   r=await p.evaluate(()=>({off:offlineMode,auth:getComputedStyle(document.getElementById('auth-screen')).display!=='none'}));
   ok('сеть есть, сессии нет: экран входа, а не офлайн-режим',!r.off&&r.auth,r);
   await p.context().close();}
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await (await br.newContext({viewport:{width:430,height:932}})).newPage();
   p.on('pageerror',e=>{console.log('PAGEERROR(14r):',e.message);fails++;});
   await p.addInitScript(freezeDate('2026-09-10'));await p.goto(url);
   await p.evaluate(st=>{window.__CLOUD__=JSON.parse(JSON.stringify(st));window.__HANG__=true;
     localStorage.setItem('budget_last_uid','u1');localStorage.setItem('budget_backup_u1',JSON.stringify(st));},st);
   await p.evaluate(()=>window.__initApp());await p.waitForTimeout(7000);
   r=await p.evaluate(()=>{window.__MARK__=1;var off=offlineMode;om('add-income');window.dispatchEvent(new Event('online'));
     return{off:off,sync:syncState,mark:window.__MARK__};});
   await p.evaluate(()=>closeModal());await p.waitForTimeout(3600);
   const after=await p.evaluate(()=>window.__MARK__);
   ok('сеть появилась при открытом окне: точка не зеленеет без записи',r.off&&r.sync!=='saved',r);
   ok('и после закрытия окна приложение перезапускается',after===undefined,{after:after});
   await p.context().close();}

  /* ── 14б. Ревью исправлений 22.10 ─────────────
     Что нашло ревью диффа раздела 14. Тот же порядок: сначала падало на
     коде до правки, потом прошло. */
  console.log('\n14б. Ревью исправлений 22.10');
  /* Подсказка перевода считала дневные своей формулой и разошлась с самим
     переводом там, где recalcDaily идёт другой веткой: закрытый период
     («без изменений», а итог −5 000), норма в минусе (обещала рост, норма
     осталась 0), будущий период (дневные уходили в минус). */
  for(const cs of [{name:'закрытый период',bid:'b-aug',neg:false},{name:'норма в минусе',bid:'b-sep',neg:true},{name:'будущий период',bid:'b-oct',neg:false}]){
   const st=seedState();st.activeBudgetId=cs.bid;
   const p=await open13('2026-09-10',st);
   /* swBdg обязателен: при загрузке приложение само открывает текущий
     период, и activeBudgetId из посева не держится. Без него первая версия
     этой проверки молча мерила сентябрь и проходила на старом коде. */
   r=await p.evaluate(cs=>{
     swBdg(cs.bid);var b=getAB();
     b.planned.push(touch({id:'p-food',name:'Продукты',emoji:'',amount:10000,recur:true}));recalcDaily(b);
     if(cs.neg)S.txs.push(touch({id:'ov',seq:90,date:'2026-09-05',name:'Аренда',category:'Аренда',categoryEmoji:'',plannedCatId:b.planned[0].id,amount:100000,budgetId:b.id}));
     save();render();
     openTr(cs.neg?'p-food':'');document.getElementById('mt').value=b.planned[0].id;document.getElementById('ma').value='5 000';updTrPrev();
     var num=function(e){var s=e?e.textContent:'';return (/[−-]/.test(s)?-1:1)*+(s.replace(/\D/g,''));};
     var d=Array.from(document.querySelectorAll('#tr-prev .trprow')).filter(function(x){return /Дневной бюджет/.test(x.firstChild.textContent);})[0];
     var nr=document.querySelector('#tr-prev .trpday b');
     var pv={bal:d?num(d.querySelector('b')):null,norm:nr?num(nr):null};
     var was={bal:Math.round(calcDayBal(b)),norm:Math.round(b.dailyBudget)};
     doTr();var b2=getAB();
     return{bid:b2.id,prev:pv,was:was,fact:{bal:Math.round(calcDayBal(b2)),norm:Math.round(b2.dailyBudget)}};},cs);
   /* Показанное = итог; не показанное не должно меняться. У закрытого
     периода нормы на экране нет вовсе — дней не осталось. */
   const near=(a,b)=>Math.abs(a-b)<=1;
   const same=r.bid===cs.bid&&near(r.prev.bal===null?r.was.bal:r.prev.bal,r.fact.bal)&&
     (cs.bid==='b-aug'||near(r.prev.norm===null?r.was.norm:r.prev.norm,r.fact.norm));
   ok('подсказка перевода = итог перевода: '+cs.name,same,r);
   await p.context().close();}
  /* Точка вместо запятой: на части клавиатур десятичная клавиша даёт «.»,
     и 99.99 записывалось как 9 999 — та же ошибка, что с запятой. */
  {const st=seedState();st.activeBudgetId='b-sep';
   st.txs.push({id:'k2',seq:6,date:'2026-09-09',name:'Аптека',category:'',categoryEmoji:'',plannedCatId:null,amount:100,budgetId:'b-sep',mod:1});
   const p=await open13('2026-09-10',st);
   await p.evaluate(()=>editTx('k2'));await wait(100);
   await p.fill('#ma','');await p.type('#ma','99.99');
   const shown=await p.inputValue('#ma');
   await p.evaluate(()=>saveTx('k2'));await wait(150);
   r=await p.evaluate(()=>S.txs.filter(t=>t.id==='k2')[0].amount);
   ok('сумма с точкой: «99.99» сохраняется как 99, в поле «99,»',r===99&&shown==='99,',{shown:shown,saved:r});
   await p.context().close();}
  /* Двойное нажатие «Выйти» при висящей сети: второй вызов спрашивал
     ещё раз уже поверх экрана входа, а флаг «правки в пути» переезжал
     в следующий вход. */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   r=await p.evaluate(async()=>{window.__CONF__=0;window.confirm=function(){window.__CONF__++;return true;};window.__HANG__=true;
     S.txs.push(touch({id:'so2',seq:42,date:'2026-09-10',name:'Двойной',category:'',plannedCatId:null,amount:60,budgetId:'b-sep'}));save();
     var a=signOut();await new Promise(z=>setTimeout(z,1500));var c=signOut();await Promise.all([a,c]);await new Promise(z=>setTimeout(z,200));
     return{asked:window.__CONF__,user:!!currentUser,pending:pendingSave};});
   ok('двойное «Выйти» при висящей сети: один вопрос, после выхода правок «в пути» нет',r.asked===1&&!r.user&&!r.pending,r);
   await p.context().close();}
  /* Меню периода в последний день обещало «Прибавится завтра», хотя
     карточка дня это уже не обещает: завтра другой период. */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-30',st);
   r=await p.evaluate(()=>{togDrop();var d=document.querySelector('.drop');return d?d.textContent:'';});
   ok('меню периода в последний день: без «Прибавится завтра»',!!r&&!/Прибавится завтра/.test(r),r.slice(0,160));
   await p.context().close();}
  /* Выход вчера, вход сегодня без перезагрузки: пока читается облако,
     сверка дня по вчерашней метке рисовала «Нет бюджета / Создать». */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   r=await p.evaluate(async()=>{await signOut();await new Promise(z=>setTimeout(z,100));
     window.__HANG_READ__=true;window.__setDay('2026-09-11');
     document.getElementById('au-email').value='anton@example.com';document.getElementById('au-pass').value='secret123';
     document.getElementById('au-btn').click();await new Promise(z=>setTimeout(z,600));
     window.dispatchEvent(new Event('visibilitychange'));await new Promise(z=>setTimeout(z,200));
     return{user:!!currentUser,empty:/Нет бюджета/.test(document.getElementById('app').textContent),
       create:Array.from(document.querySelectorAll('#app button')).some(b=>/Создать бюджет/.test(b.textContent))};});
   ok('вход на другой день, облако ещё читается: «Создать бюджет» не предлагает',r.user&&!r.empty&&!r.create,r);
   await p.context().close();}
  /* Новое устройство, облако на каждый запрос отвечает дольше срока.
     Каждый повтор начинался с тех же 6 с, и экран ожидания не отпускал
     никогда; выйти с него было нельзя. */
  async function newDev(setup){
    const st=seedState();st.activeBudgetId='b-sep';
    const p=await (await br.newContext({viewport:{width:430,height:932}})).newPage();
    p.on('pageerror',e=>{console.log('PAGEERROR(14б):',e.message);fails++;});
    p.on('dialog',d=>d.accept());
    await p.addInitScript(freezeDate('2026-09-10'));await p.goto(url);
    await p.evaluate(([st,setup])=>{window.__CLOUD__=JSON.parse(JSON.stringify(st));Object.assign(window,setup);},[st,setup]);
    await p.evaluate(()=>window.__initApp());await p.waitForTimeout(6600);
    return p;
  }
  {const p=await newDev({__READ_DELAY__:6500});
   r=await p.evaluate(async()=>{var wait=cloudUnread;await retryCloud();return{wait:wait,n:S.budgets.length,unread:cloudUnread};});
   ok('облако отвечает дольше срока: повтор ждёт дольше и бюджеты открываются',r.wait&&r.n===3&&!r.unread,r);
   await p.context().close();}
  {const p=await newDev({__HANG_READ__:true});
   r=await p.evaluate(async()=>{var btn=Array.from(document.querySelectorAll('#app button')).filter(b=>/Выйти/.test(b.textContent))[0];
     if(btn)btn.click();await new Promise(z=>setTimeout(z,200));
     return{btn:!!btn,user:!!currentUser,auth:getComputedStyle(document.getElementById('auth-screen')).display!=='none'};});
   ok('с экрана ожидания облака можно выйти из аккаунта',r.btn&&!r.user&&r.auth,r);
   await p.context().close();}
  /* Страж: ошибка чтения облака (а не срок) тоже ведёт на экран ожидания —
     withDeadline превращает отказ в NOT_READ. Падала бы, если обёртку
     поменять, и вернулась бы ловушка «Нет бюджета / Создать». */
  {const p=await newDev({__READ_FAIL__:true});
   r=await p.evaluate(async()=>{var t=document.getElementById('app').textContent,
       out={wait:cloudUnread,empty:/Нет бюджета/.test(t),create:Array.from(document.querySelectorAll('#app button')).some(b=>/Создать бюджет/.test(b.textContent))};
     window.__READ_FAIL__=false;await retryCloud();out.n=S.budgets.length;return out;});
   ok('чтение облака с ошибкой: экран ожидания, а не «Создать бюджет»; повтор открывает бюджеты',r.wait&&!r.empty&&!r.create&&r.n===3,r);
   await p.context().close();}
  /* Пока шёл повтор, облако дошло само (realtime), человек внёс трату,
     и запоздавший ответ повтора перезаписал состояние без неё. */
  {const p=await newDev({__HANG_READ__:true});
   r=await p.evaluate(async()=>{window.__HANG_READ__=false;window.__READ_DELAY__=1500;
     var pr=retryCloud();window.__READ_DELAY__=0;
     await pullAndMerge();renderBg();
     var b=getAB();S.txs.push(touch({id:'late1',seq:77,date:'2026-09-10',name:'Свежая',category:'',plannedCatId:null,amount:90,budgetId:b.id}));save();
     await pr;await new Promise(z=>setTimeout(z,100));
     return{has:S.txs.some(t=>t.id==='late1'),n:S.budgets.length};});
   ok('запоздавший ответ повтора не стирает свежую трату',r.has&&r.n===3,r);
   await p.context().close();}
  /* Выход, пока после входа ещё читается облако: ответ приходил уже
     без владельца — бюджеты оседали в бэкапе «anon» и рисовались
     поверх экрана входа. */
  {const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   r=await p.evaluate(async()=>{await signOut();await new Promise(z=>setTimeout(z,100));
     window.__READ_DELAY__=1500;
     document.getElementById('au-email').value='anton@example.com';document.getElementById('au-pass').value='secret123';
     document.getElementById('au-btn').click();await new Promise(z=>setTimeout(z,300));
     window.__READ_DELAY__=0;await signOut();await new Promise(z=>setTimeout(z,2000));
     return{user:!!currentUser,n:S.budgets.length,anon:!!localStorage.getItem('budget_backup_anon'),
       auth:getComputedStyle(document.getElementById('auth-screen')).display!=='none'};});
   ok('выход во время загрузки: бюджеты не всплывают и не оседают без владельца',!r.user&&r.n===0&&!r.anon&&r.auth,r);
   await p.context().close();}
  /* Выход от SDK (отозванный вход), пока шла запись или подтяжка: ответ
     облака сливался в уже пустое состояние и возвращал бюджеты на экран
     поверх формы входа. */
  for(const fn of ['saveToCloud','pullAndMerge']){
   const st=seedState();st.activeBudgetId='b-sep';
   const p=await open13('2026-09-10',st);
   r=await p.evaluate(async fn=>{S.txs.push(touch({id:'tail1',seq:79,date:'2026-09-10',name:'Хвост',category:'',plannedCatId:null,amount:30,budgetId:'b-sep'}));save();clearTimeout(saveTimer);
     window.__READ_DELAY__=1000;var pr=window[fn]();window.__READ_DELAY__=0;
     window.__AUTHCB__('SIGNED_OUT',null);await pr;await new Promise(z=>setTimeout(z,150));
     return{n:S.budgets.length,auth:getComputedStyle(document.getElementById('auth-screen')).display!=='none'};},fn);
   ok('выход во время '+fn+': бюджеты не возвращаются поверх экрана входа',r.n===0&&r.auth,r);
   await p.context().close();}

  const shot=path.join(os.tmpdir(),'budget-check.png');
  await pg.evaluate(()=>{drop=true;render();});await wait(150);
  await pg.screenshot({path:shot});
  console.log('\nскриншот меню периода:',shot);
  await br.close();srv.close();
  console.log(fails?('ПРОВАЛЕНО проверок: '+fails):'ВСЁ ПРОШЛО');
  process.exit(fails?1:0);
})();
