from pathlib import Path
from html import escape
import subprocess
P=Path(__file__).parent
paths={'circle':'M24 1a23 23 0 1 0 0 46a23 23 0 1 0 0-46Z','triangle':'M18.6 7.7C21.5 2.5 27.1 2.8 30.1 8C33.6 14 40.6 25 44.1 33.4C46.7 39.6 43.2 43.4 36.3 44.1C29 44.9 17.5 44.7 10.8 43.7C4.4 42.7 1.7 38 4.6 32.5C8.5 25 14.5 14.5 18.6 7.7Z','squircle':'M24 2C42 2 46 6 46 24C46 42 42 46 24 46C6 46 2 42 2 24C2 6 6 2 24 2Z'}
# Eyes follow avatarEyes: seed 0, direction +1, rise -4, same capsule dimensions and tilts.
def avatar(x,y,size,shape,color):
  anchors={'circle':(23,8.6),'triangle':(30,6.2),'squircle':(22.5,8.2)}
  cy,off=anchors[shape]; a=24+off
  eyes=''
  for cx,ey,w,h,ang in [(a-3.9,cy-4+.65,4.7,9.4,-18),(a+3.2,cy-4-.9,3.6,7.7,-23)]:
    eyes+=f'<rect x="{cx-w/2}" y="{ey-h/2}" width="{w}" height="{h}" rx="{w/2}" fill="#fff" transform="rotate({ang} {cx} {ey})"/>'
  return f'<g transform="translate({x} {y}) scale({size/48})"><path d="{paths[shape]}" fill="{color}"/>{eyes}</g>'
def text(x,y,s,size=16,fill='#f8f7f4',weight=500,extra=''):
 return f'<text x="{x}" y="{y}" font-size="{size}" font-weight="{weight}" fill="{fill}" {extra}>{escape(s)}</text>'
def rect(x,y,w,h,r,fill,stroke='none',sw=1): return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"/>'
def watch(x,y):
 return rect(x+66,y-32,118,350,38,'#d1d0ce')+rect(x,y,250,286,61,'#4c4d50')+rect(x+5,y+5,240,276,57,'#161719','#8b8b8b',2)+rect(x+14,y+14,222,258,49,'#000')+rect(x+247,y+72,11,42,5,'#777')
def phone(x,y): return rect(x,y,270,548,48,'#363738')+rect(x+5,y+5,260,538,43,'#090a0b','#747474',1)+rect(x+90,y+15,90,23,12,'#000')
def label(x,num,title,sub):
 return text(x,235,num,13,'#7b7b78',700)+text(x,263,title,22,'#161719',700)+text(x,286,sub,13,'#747472',500)
def mic(x,y,c):
 return rect(x-5,y-12,10,16,5,c)+f'<path d="M{x-9} {y-3}v2a9 9 0 0 0 18 0v-2M{x} {y+8}v5m-5 0h10" stroke="{c}" stroke-width="2" fill="none" stroke-linecap="round"/>'
def wave(x,y,c):
 return ''.join(rect(x-13+i*6,y-h/2,3,h,1.5,c) for i,h in enumerate([9,22,30,17,8]))
def face(x,y,d):
 c=d['color'];s=watch(x,y)
 if d['kind']==1:
  s+=text(x+33,y+55,'ВТ',12,c,700)+text(x+33,y+82,'15',24,'white',700)
  s+=text(x+218,y+106,'10:09',49,'white',600,'text-anchor="end"')
  s+=rect(x+30,y+105,50,50,25,'#30230f')+wave(x+56,y+130,c)
  s+=text(x+34,y+193,'GLASSBOT',12,c,700)+text(x+34,y+218,'Ближайшее · 11:30',18,'white',600)+text(x+34,y+239,'В работе · 2',13,'#bcbcbc')
  return s
 if d['kind']==2:
  import math
  cx=x+125;cy=y+143
  for i in range(60):
   a=i*math.pi/30;r=91 if i%5==0 else 96
   s+=f'<path d="M{cx+math.sin(a)*r} {cy+math.cos(a)*r}L{cx+math.sin(a)*100} {cy+math.cos(a)*100}" stroke="#969696" stroke-width="{2 if i%5 else 4}"/>'
  s+=text(cx,cy-49,'ВТ 15',16,c,700,'text-anchor="middle"')+mic(cx-53,cy+6,c)+wave(cx+53,cy+6,c)+avatar(cx-19,cy+32,38,'squircle',c)
  s+=f'<path d="M{cx-43} {cy-24}L{cx} {cy}l58 -42" stroke="white" stroke-width="6" fill="none" stroke-linecap="round"/><path d="M{cx} {cy}l-52 69" stroke="{c}" stroke-width="2"/>'
  for dx,dy,t in [(37,53,'17°'),(210,53,'82%'),(38,239,'UV 2'),(206,239,'7:30')]:s+=text(x+dx,y+dy,t,11,c,700,'text-anchor="middle"')
  return s
 s+=text(x+30,y+50,'ВТ 15',14,c,700)+text(x+132,y+51,'10:09',28,'#fff',600)
 s+=rect(x+28,y+72,194,83,13,'#17181b')+text(x+39,y+95,'GLASSBOT · СВОДКА',10,c,700)+text(x+39,y+117,'3 дела сегодня',17,'#fff',700)+text(x+39,y+139,'Дальше · встреча в 11:30',10,'#b8b8bb')
 for dx,icon,caption in [(49,'◉','ДИКТ.'),(125,'●','ЗАПИСЬ'),(201,'✦','АГЕНТ')]:
  s+=f'<circle cx="{x+dx}" cy="{y+197}" r="22" fill="#191a1c"/>' + (mic(x+dx,y+197,c) if dx==49 else wave(x+dx,y+197,c) if dx==125 else avatar(x+dx-13,y+184,26,"circle",c))+text(x+dx,y+236,caption,8,'#bbb',700,'text-anchor="middle"')
 return s
def full(x,y,d):
 c=d['color'];s=watch(x,y)+text(x+125,y+42,'10:09',13,'#aaa',600,'text-anchor="middle"')
 if d['kind']==1:
  return s+avatar(x+25,y+49,185,'triangle',c)+rect(x+177,y+56,42,42,21,'#178aff')+mic(x+198,y+77,'white')+wave(x+125,y+244,c)
 if d['kind']==2:
  return s+rect(x+77,y+58,96,22,11,'#153732')+text(x+125,y+73,'ГОТОВО',11,c,700,'text-anchor="middle"')+text(x+125,y+109,'План встречи',20,'white',600,'text-anchor="middle"')+text(x+125,y+132,'уже в заметках',18,'white',500,'text-anchor="middle"')+avatar(x+64,y+142,120,'squircle',c)
 s+=avatar(x+66,y+59,118,d['shape'],c)
 s+=text(x+125,y+202,d['watchline'],17,'#fff',700,'text-anchor="middle"')+text(x+125,y+224,d['watchsub'],11,'#aaa',500,'text-anchor="middle"')
 s+=rect(x+70,y+239,110,24,12,'#28292c')+text(x+125,y+255,d['watchbutton'],10,'#fff',700,'text-anchor="middle"')
 return s
def deep(x,y,d):
 c=d['color'];s=watch(x,y)+text(x+30,y+42,'‹  '+d['deep_title'],15,'#fff',700)+text(x+210,y+42,'10:09',10,'#aaa',500,'text-anchor="end"')
 if d['kind']==0:
  s+=text(x+29,y+76,'СЕГОДНЯ',10,c,700)+text(x+29,y+103,'3 дела',23,'#fff',700)
  for i,(t,sub) in enumerate([('Подготовить встречу','11:30 · Работа'),('Отправить макет','14:00 · Команда'),('Купить кофе','Вечером')]):
   yy=y+123+i*42;s+=f'<circle cx="{x+39}" cy="{yy+8}" r="7" fill="none" stroke="{c}" stroke-width="2"/>'+text(x+56,yy+7,t,12,'#fff',600)+text(x+56,yy+22,sub,10,'#929296')
 elif d['kind']==1:
  s+=text(x+29,y+78,'ИДЁТ ЗАПИСЬ',10,c,700)+text(x+29,y+115,'00:18',31,'#fff',700)
  for i in range(23):
   h=[8,15,24,12,31,19,9,23,34,16,25,11,20,30,13,24,9,18,28,12,22,14,8][i];s+=rect(x+29+i*8,y+151-h/2,3,h,2,c)
  s+=text(x+29,y+193,'«Идея для проекта…»',12,'#ddd')+rect(x+55,y+218,140,30,15,c)+text(x+125,y+238,'■  Завершить',12,'#151515',700,'text-anchor="middle"')
 else:
  s+=text(x+29,y+77,'СЛЕДУЮЩИЙ ШАГ',10,c,700)+text(x+29,y+104,'Подготовить',19,'#fff',700)+text(x+29,y+127,'встречу',19,'#fff',700)+text(x+29,y+155,'Я соберу заметки и',12,'#bbb')+text(x+29,y+173,'напомню за 15 минут.',12,'#bbb')+rect(x+29,y+199,192,34,17,c)+text(x+125,y+221,'Готово',13,'#151515',700,'text-anchor="middle"')
 return s
def iphone(x,y,d):
 c=d['color'];s=phone(x,y)+text(x+25,y+38,'9:41',13,'#fff',700)+text(x+245,y+38,'● ◒',11,'#fff',600,'text-anchor="end"')
 s+=text(x+24,y+76,'GlassBot',22,'#fff',700)+text(x+244,y+76,'•••',18,'#aaa',700,'text-anchor="end"')
 if d['kind']==1:
  s+=avatar(x+75,y+93,120,'triangle',c)+text(x+135,y+249,'Новая запись',22,'white',700,'text-anchor="middle"')+text(x+135,y+276,'Идея для проекта',13,'#999',500,'text-anchor="middle"')
  for i in range(27):
   h=[10,30,46,31,7,20,56,35,11][i%9];s+=rect(x+29+i*8,y+335-h/2,4,h,2,c)
  return s+text(x+135,y+400,'00:18',24,'white',700,'text-anchor="middle"')+rect(x+28,y+435,92,54,27,'#242425')+text(x+74,y+468,'Пауза',14,'white',600,'text-anchor="middle"')+rect(x+131,y+435,109,54,27,c)+text(x+186,y+468,'Сохранить',14,'#222',700,'text-anchor="middle"')
 if d['kind']==2:
  s+=rect(x+65,y+104,187,65,19,'#242425')+text(x+79,y+131,'Подготовь план встречи',13,'white',600)+text(x+79,y+151,'и напомни за 15 минут',13,'white',600)
  s+=avatar(x+20,y+197,40,'squircle',c)+text(x+71,y+224,'Готово',19,c,700)
  for i,t in enumerate(['Изучил 4 заметки','Собрал план встречи','Напоминание на 11:15']):
   s+=text(x+28,y+269+34*i,'✓',13,c,700)+text(x+51,y+269+34*i,t,14,'white',500)
  return s+rect(x+23,y+368,222,47,23,'#153732')+text(x+134,y+397,'Открыть план',14,c,700,'text-anchor="middle"')+rect(x+19,y+468,232,52,26,'#242425')+text(x+37,y+499,'Ещё поручение…',14,'#aaa')+mic(x+224,y+494,c)
 s+=rect(x+16,y+93,238,142,22,d['card'])+avatar(x+32,y+110,70,d['shape'],c)+text(x+117,y+132,d['hello'],15,'#fff',700)+text(x+117,y+153,d['hello2'],11,'#c2c2c4')+text(x+117,y+170,d['hello3'],11,'#c2c2c4')+rect(x+117,y+185,112,28,14,c)+text(x+173,y+203,d['cta'],10,'#171717',700,'text-anchor="middle"')
 s+=text(x+23,y+267,d['section'],17,'#fff',700)+text(x+242,y+267,'Все  ›',11,c,600,'text-anchor="end"')
 for i,(title,sub) in enumerate(d['rows']):
  yy=y+284+i*61;s+=rect(x+16,yy,238,52,13,'#1b1c1f')+f'<circle cx="{x+37}" cy="{yy+25}" r="11" fill="{c}" opacity=".25"/>'+text(x+37,yy+29,['✓','◉','✦'][i],10,c,700,'text-anchor="middle"')+text(x+57,yy+21,title,12,'#fff',600)+text(x+57,yy+38,sub,10,'#999')
 s+=rect(x+16,y+483,238,42,18,'#222326')+text(x+39,y+509,'⌂',17,c,700)+text(x+92,y+508,'Дела',11,'#aaa')+text(x+149,y+508,'Заметки',11,'#aaa')+text(x+224,y+508,'●',13,'#aaa')
 return s
D=[dict(kind=0,name='ТИХИЙ СПУТНИК',tag='Персонаж рядом с вашим днём',color='#b9a6fa',card='#302a40',shape='circle',watchline='Всё под контролем',watchsub='Сегодня у вас 3 дела',watchbutton='Показать дела',deep_title='Дела',hello='Доброе утро',hello2='Я рядом. Начнём',hello3='с самого важного?',cta='Открыть день',section='Ваш день',rows=[('Подготовить встречу','Сегодня · 11:30'),('Голосовая заметка','Вчера · 0:24'),('Отправить макет','Сегодня · 14:00')]),dict(kind=1,name='ГОЛОС В МОМЕНТЕ',tag='Мысль превращается в действие',color='#f0a13a',card='#3b3025',shape='triangle',watchline='Я слушаю',watchsub='Нажмите и говорите',watchbutton='●  Записать',deep_title='Запись',hello='Есть мысль?',hello2='Запишите её сейчас,',hello3='а я помогу разобрать.',cta='Начать запись',section='Последние заметки',rows=[('Идея для проекта','Сегодня · 0:18'),('Встреча с командой','Вчера · 1:12'),('Напомнить о письме','Понедельник · 0:09')]),dict(kind=2,name='АГЕНТ В ДЕЛЕ',tag='От намерения к следующему шагу',color='#53baa7',card='#223b37',shape='squircle',watchline='Я уже помог',watchsub='Есть следующий шаг',watchbutton='Посмотреть',deep_title='Агент',hello='Всё готово',hello2='Собрал главное',hello3='к вашей встрече.',cta='Посмотреть',section='В работе',rows=[('Подготовить встречу','План готов · 11:30'),('Заметка про проект','Создано дело'),('Напомнить команде','Ожидает подтверждения')])]
for d in D:
 svg=f'''<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1120" viewBox="0 0 1600 1120"><rect width="1600" height="1120" fill="#f2f1ed"/><style>text{{font-family:-apple-system,BlinkMacSystemFont,'Helvetica Neue',Arial,sans-serif;letter-spacing:-.15px}}</style>'''
 svg+=text(70,66,'GLASSBOT  /  КОНЦЕПЦИИ ДЛЯ APPLE WATCH И IPHONE',13,'#777773',700)+text(70,135,d['name'],48,'#171719',750)+text(72,175,d['tag'],20,'#777773')+text(1528,130,'0'+str(d['kind']+1),58,'#d0d0ca',700,'text-anchor="end"')
 svg+=f'<path d="M70 202H1530" stroke="#d9d9d3"/>'
 svg+=label(70,'01 / ЦИФЕРБЛАТ',['Modular','Modular Compact','Infograph'][d['kind']],'Системный циферблат · watchOS 10')+label(410,'02 / АГЕНТ','На весь экран','Персонаж и быстрое действие')+label(750,'03 / ПРИЛОЖЕНИЕ','Внутри приложения','Контекст и управление')+label(1110,'04 / IPHONE','На телефоне','Продолжение на телефоне')
 svg+=face(70,337,d)+full(410,337,d)+deep(750,337,d)+iphone(1110,337,d)
 svg+=text(70,715,'СИСТЕМНЫЕ СЛОТЫ',11,'#858581',700)+text(70,744,['Сводка · диктовка · запись · агент','Быстрая запись и сводка','Стрелки и быстрые действия'][d['kind']],17,'#252525',700)+text(70,770,'Нажмите, чтобы открыть раздел.',14,'#777773')
 svg+=text(410,715,'БЫСТРЫЙ КОНТАКТ',11,'#858581',700)+text(410,744,'Один взгляд — одно действие',17,'#252525',700)+text(410,770,'Силуэт GlassBot и понятный статус.',14,'#777773')
 svg+=text(750,715,'ПРОДОЛЖЕНИЕ',11,'#858581',700)+text(750,744,'Всё важное под рукой',17,'#252525',700)+text(750,770,'Детали внутри приложения часов.',14,'#777773')
 svg+=f'<path d="M70 972H1530" stroke="#d9d9d3"/>' + text(70,1008,'GLASSBOT   /   DESIGN STUDY',12,'#777773',700)+text(1530,1008,'APPLE WATCH SE 1 · WATCHOS 10',12,'#777773',700,'text-anchor="end"')+text(70,1040,'Концепт интерфейса. Расположение виджетов схематичное. Функции на эскизах могут отличаться от тестовой сборки.',13,'#92928d')+'</svg>'
 name=['01-companion','02-voice','03-agent'][d['kind']]
 (P/(name+'.svg')).write_text(svg)
 subprocess.run(['rsvg-convert','-o',str(P/(name+'.png')),str(P/(name+'.svg'))],check=True)
