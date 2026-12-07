// Веб-конфіг Firebase. Це не секрет: він однаково видно кожному, хто
// відкрив сторінку; доступ до даних обмежують правила у firestore.rules.
// null — хмари немає, застосунок працює лише в межах пристрою.
export const FIREBASE = {
  apiKey: 'AIzaSyDPjvrUNgQUqUAZysxLNmY1EECM_9qr0Qc',
  authDomain: 'mywatchshelf.firebaseapp.com',
  projectId: 'mywatchshelf',
  storageBucket: 'mywatchshelf.firebasestorage.app',
  messagingSenderId: '520582060325',
  appId: '1:520582060325:web:eda9af48604111f08662cc',
};

// Веб-клієнт Google для входу (той, що Firebase створив сам). Теж не
// секрет. Адреса сайту має стояти серед його «Authorized redirect URIs».
// Адреса, на яку Google повертає після входу. Має збігатися з дозволеною
// в клієнті буква в букву, тому беремо її звідси, а не з рядка браузера:
// сайт відкривається і як /mywatchshelf/, і як /MyWatchShelf/index.html.
// Звідки брати власний індекс каталогу (його щодня збирає tools/index.mjs
// і кладе в гілку data). На localhost береться з теки data/ поруч.
export const INDEX_URL = 'https://raw.githubusercontent.com/Ledron-mf-dude/MyWatchShelf/data/';
export const SITE_URL = 'https://ledron-mf-dude.github.io/MyWatchShelf/';
export const GOOGLE_CLIENT_ID = '520582060325-j9lute0q05tdusso96qqnbso6ak2l39j.apps.googleusercontent.com';

// Перемикачі переїзду особистого (записи, друзі, списки, налаштування)
// з Firestore на Диск Google кожної людини (тека застосунку).
// - driveFor: масив uid, кому ввімкнено нову схему, або рядок 'all'.
//   Порожній масив — нова схема вимкнена всім, сайт поводиться як раніше.
//   Спершу сюди дописують uid автора й кількох друзів, потім ставлять 'all'.
//   Увага: прибрати uid звідси — це повернення назад для цієї людини: її пристрій
//   знову в старому режимі, і його перший знімок віддає у Firestore все свіжіше,
//   зокрема те, що досі було лише на Диску.
// - legacyUntil: дата ISO ('2027-03-01'), після якої старий режим (особисте
//   у Firestore) більше не вмикається для тих, хто не перейшов, — лише тим, кому
//   нову схему ввімкнено (хто поза списком uid у driveFor, лишається в старому
//   режимі); '' — дати ще немає, старий режим працює. Ставлять, коли всі активні
//   люди вже на Диску.
// - tail: у режимі Диска під час запуску ще читати старі колекції Firestore,
//   щоб підхопити те, що записали з пристроїв без нової версії. Вимикають
//   (false), коли старі колекції перестали поповнюватись.
// - rollback: true — аварійне повернення: усі в старому режимі, позначка
//   переходу ігнорується. Типово false; вмикають лише при серйозній біді.
export const PERSONAL = { driveFor: ['T2UQdKEXRbbGpdV804Q2sWETpo02'], legacyUntil: '', tail: true, rollback: false };
