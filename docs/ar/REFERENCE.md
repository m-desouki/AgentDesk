<div dir="rtl">

# مرجع AgentDesk

[English](../REFERENCE.md) · [README](../../README.ar.md) · [الدليل](GUIDE.md)

1. [ملف الإعدادات](#1-ملف-الإعدادات)
2. [الأوامر](#2-الأوامر)
3. [أوامر slash والمهارة](#3-أوامر-slash-والمهارة)
4. [أدوات MCP](#4-أدوات-mcp)
5. [متغيرات البيئة](#5-متغيرات-البيئة)
6. [نقاط HTTP المحلية](#6-نقاط-http-المحلية)

## 1. ملف الإعدادات

`<project root>/.claude/monitor.json`. لكل مشروع ملف واحد. المفتاحان `name` و`port` وحدهما إلزاميان.

المسارات نسبية إلى جذر المشروع (المجلد الذي يحتوي على `.claude/`)، ما عدا `backlogDir` و`gate.testDir` فهما نسبيان إلى `repo`. المفاتيح `repo` و`worktreesDir` و`stateDir` و`archiveDir` و`backlogDir` و`gate.testDir` و`gate.testNames` و`usage.pricesFile` و`pages.map` يجب أن تبقى داخل جذر المشروع (`repo` و`worktreesDir` منذ 0.2.1). وتتبع الروابط الرمزية قبل هذا التحقق (منذ 0.2.45): المجلد الذي يؤدي إلى الخارج، أو الرابط داخل مجلد الحالة أو الأرشيف حيث تكتب لوحة المتابعة، يرفض مع ذكر السبب. الملف الذي يسميه `MONITOR_CONFIG` غير مقيد. يرفض مجلد المنزل وجذر القرص جذرا للمشروع. أي تغيير في الملف يسري عند إعادة تشغيل الخادم (`agentdesk stop` ثم `agentdesk start`). أما الأوامر فتقرؤه في كل تشغيل.

يجوز أن تكتب أرقام `scheduler` (ومعها `budget` و`impact`) و`requests.staleAfterHours` نصوصا أيضا (`"10"`): فتحتسب أرقاما. ورقم المجدول الذي ليس رقما، أو الخارج عن مداه، يرجع إلى قيمته الافتراضية.

يوجد مثال كامل في [`examples/demo/monitor.json`](../../examples/demo/monitor.json).

### المستوى الأعلى

| المفتاح | النوع | الافتراضي | مثال | المعنى |
| --- | --- | --- | --- | --- |
| `name` | نص، إلزامي | لا يوجد | `"my-app"` | اسم المشروع. يظهر في مخرجات الأوامر ويستخدم في العنوان الافتراضي |
| `port` | عدد صحيح 1024-65535، إلزامي | لا يوجد | `6400` | المنفذ الخاص بالمشروع. يرتبط الخادم بالعنوان `127.0.0.1` فقط. لا يجوز أن يتشارك مشروعان منفذا واحدا |
| `title` | نص | `"AgentDesk - <name>"` | `"AgentDesk - My app"` | عنوان تبويب المتصفح |
| `language` | `"en"` أو `"ar"` | `"en"` | `"ar"` | اللغة الافتراضية للصفحة (يستطيع كل مشاهد تبديلها)، ولغة أسطر الأخبار التي يكتبها المنظف وحارس الحالة. أي قيمة أخرى تعد `en` |
| `openInBrowser` | قيمة منطقية | `true` | `false` | `true`: يبقي الأمران `init` و`start` مدخلا للوحة المتابعة في الملف `.claude/launch.json`، ويطلب من الجلسة عند بدئها فتح الصفحة في لوحة المتصفح داخل تطبيق Claude لسطح المكتب. و`false` يوقف الأمرين |
| `repo` | مسار | `"."` | `"app"` | نسخة عمل git الرئيسية، إذا لم تكن جذر المشروع |
| `backlogDir` | مسار نسبي إلى `repo` | `"backlog"` | `"docs/backlog"` | مجلد Backlog.md |
| `worktreesDir` | مسار | `"worktrees"` | `"wt"` | مكان كل worktree للمهام. المجلد المسمى `TASK-12` هناك يخص تلك المهمة |
| `mainBranch` | نص | `"main"` | `"trunk"` | الفرع الذي تصل إليه عمليات الدمج |
| `stateDir` | مسار | `".monitor/state"` | `"monitor/state"` | مجلد الحالة ([الدليل، القسم 10](GUIDE.md#10-مجلد-الحالة-ملفا-ملفا)) |
| `archiveDir` | مسار | `archive` بجانب مجلد الحالة (`.monitor/archive`) | `"monitor/archive"` | المكان الذي تنقل إليه الأخبار القديمة والطلبات والسجلات |
| `protectedPorts` | قائمة منافذ | `[]` | `[6420]` | منافذ إضافية لا يمسها المنظف أبدا، مثل لوحة Backlog.md. المنفذ الخاص بالمشروع محمي دائما |
| `permanentWorktrees` | قائمة أسماء | `[]` | `["deploy"]` | مجلدات worktree لا تزال أبدا ولا تسرد ضمن المساعدين |
| `remoteHosts` | قائمة أسماء مضيفين | `[]` | `["app.example.com"]` | المهمة الخلفية التي يذكر أمرها أحد هذه المضيفين تظهر بأيقونة الخادم (Linux) بدل الأيقونة المحلية. أما صفوف النشر ومهام `systemd-run` والأوامر التي تستعمل `ssh` أو `scp` أو `sftp` أو `rsync` إلى جهاز بعيد فتظهر دائما مهام خادم |

### `gate`

| المفتاح | النوع | الافتراضي | مثال | المعنى |
| --- | --- | --- | --- | --- |
| `gate.lanes.full.command` | نص | `"npm run verify"` | `"npm test"` | أمر الفحص الكامل (`MAIN` وكل رقم ليس مهمة) |
| `gate.lanes.fast.command` | نص | لا يوجد مسار سريع | `"npm run test:fast"` | أمر أسرع اختياري لفحوص `TASK-n` |
| `gate.lanes.<lane>.usualSeconds` | رقم | `300` (`360` للمسار الكامل المدمج) | `40` | المدة المعتادة للمسار، لشريط الوقت. قيمة ابتدائية فقط: بعد 3 تشغيلات ناجحة يستخدم وسيط آخر 5 |
| `gate.lanes.<lane>.requiresScript` | نص | `""` | `"test:fast"` | سكربت npm يجب أن يوجد في نسخة العمل ليعمل هذا المسار. إذا غاب يعمل المسار الكامل |
| `gate.lanes.<lane>.planCommand` | نص | `""` | `"node scripts/test-lane.js plan touched"` | يعمل في نسخة العمل قبل أي مسار غير الكامل. آخر سطر يطبعه هو `{"browserFiles": [...]}`. إذا كانت القائمة غير فارغة، أو تعذرت قراءة الخطة، يأخذ الفحص قفل المتصفح للمشروع: ينتظر الفحص الكامل الجاري، والفحص الكامل ينتظره. الفحص بقائمة فارغة أو بلا planCommand لا يأخذ القفل |
| `gate.lanes.<lane>.explain` | نص | `""` | `"Lint and unit tests"` | وصف حر للمسار، تعيده النقطة `/api/gates` |
| `gate.testDir` | مسار نسبي إلى `repo` | `"test"` | `"tests"` | مجلد الاختبارات، ويستخدم لعد الاختبارات |
| `gate.jobCommands` | قائمة نصوص | `[]` | `["\\bpnpm (run )?test\\b", "\\bpytest\\b"]` | تعابير نمطية لأوامر الفحص الخاصة بالمشروع. أمر Bash خلفي من الجلسة الرئيسية يطابق أحدها يصبح صف فحص على اللوحة، مثل `agentdesk gate MAIN` (منذ 0.2.1). يسجل المهمة فقط، أما عدادات الفحص فمن `agentdesk gate` |
| `gate.testNames` | مسار | لا يوجد | `"test-names.json"` | خريطة بالشكل `{ "file.test.js": "Readable name" }` للعرض المباشر للاختبارات. الملفات غير الموجودة فيها تأخذ اسما مولدا من اسم الملف |
| `gate.timeoutSeconds` | رقم، `0` = بلا حد | `3600` | `1800` | الفحص الذي يطول أكثر من ذلك يوقف ويفشل |
| `gate.streamEvents` | `true`, `false` | `true` | `false` | يطبع الفحص `GATE-STEP` / `GATE-FAIL` / `GATE-DONE` أسطر أحداث إلى جانب مخرجاته (منذ 0.2.2). الخيار `--no-stream` يوقفها لتشغيلة واحدة، و`--events-only` يطبعها دائما |
| `gate.killGuard` | `"block"` أو `"warn"` أو `"off"` | `"block"` | `"warn"` | ما يفعله حارس الإيقاف أثناء عمل الفحص |
| `gate.checkoutGuard` | `"block"` أو `"warn"` أو `"off"` | `"block"` | `"warn"` | ما يفعله حارس نسخة العمل مع `git checkout`/`switch`/`reset --hard`/`merge`/`rebase`/`pull` في نسخة عمل يختبرها فحص |

لا يسمح إلا بالمسارين `fast` و`full`.

### `deploy`

| المفتاح | النوع | الافتراضي | مثال | المعنى |
| --- | --- | --- | --- | --- |
| `deploy.backupPattern` | نص فيه `{stamp}` | `""` | `"backups/before-deploy-{stamp}.sql.gz"` | إذا حدد وجب أن يأتي كل سجل نشر مع ختم نسخة احتياطية، ويحفظ السجل النمط بعد ملء الختم فيه |

### `janitor`

| المفتاح | النوع | الافتراضي | مثال | المعنى |
| --- | --- | --- | --- | --- |
| `janitor.unscopedKinds` | قائمة من `"chrome"` و`"sim"` و`"emulator"` | `[]` | `["chrome"]` | الأنواع التي يجوز للمنظف إغلاقها اعتمادا على سجل الملكية الخاص بالمشروع حتى إذا لم يربطها أصل حي بالمشروع. من دون هذا التفعيل لا يعتد إلا بالأصل الحي |
| `janitor.mainCheckoutGateOnly` | قيمة منطقية | `false` | `true` | `true`: الفحوص وحدها تشغل خادم تطوير في نسخة العمل الرئيسية، فالمتروك هناك يغلق مهما كان عمره. `false`: خادم التطوير في نسخة العمل الرئيسية لا يغلق أبدا، بل يسأل عنه فقط |
| `janitor.fixtureScripts` | قائمة مسارات | `["scripts/qa-fixture-server.js"]` | `["tools/fixture.js"]` | السكربتات التي يعدها المنظف خادم اختبار |
| `janitor.nextLauncherScripts` | قائمة مسارات | `["scripts/start-next.js"]` | `[]` | السكربتات التي تشغل Next.js داخل العملية نفسها |
| `janitor.plumbingScripts` | قائمة مسارات | `["scripts/test-lane.js", "scripts/test-mariadb-isolated.js"]` | `["scripts/run-tests.js"]` | مغلفات تكتفي بتشغيل أشياء أخرى. تتخطى عند البحث عن صاحب العملية |
| `janitor.disposableIgnored` | قائمة أسماء | `[]`، تضاف إلى القائمة المدمجة | `["runtime"]` | ملفات متجاهلة يجوز أن تفقد مع worktree مدمجة. المدمج: `node_modules`، `.next`، `dist`، `build`، `out`، `coverage`، `.turbo`، `.cache`، `.DS_Store`. أي ملف متجاهل آخر يمنع إزالة worktree |

### `scheduler`

[الاقتراح التالي](GUIDE.md#الاقتراح-التالي). الرقم الخارج عن مداه، أو الذي ليس رقما، يرجع إلى القيمة الافتراضية. أما قيمة `mode` أو `learning.mode` غير المعروفة فخطأ في الإعدادات.

| المفتاح | النوع | الافتراضي | المدى | المعنى |
| --- | --- | --- | --- | --- |
| `scheduler.mode` | `"suggest"`، `"off"` | `"suggest"` | | `off`: بلا اقتراحات (ويبقى وقت الانتهاء المتوقع ظاهرا) |
| `scheduler.intervalSeconds` | رقم | `180` | 120-300 | كل كم ثانية تسجل دورة |
| `scheduler.loadStart` | رقم | `8.5` | 0.5-1000، ولا يزيد على `loadHard` | لا بدء يرفع الحمل المتوقع فوقه |
| `scheduler.loadHard` | رقم | `10` | 1-1000 | لا يقترح شيء عند هذا الحمل |
| `scheduler.maxGates` | رقم | `4` | 1-16 | الفحوص في وقت واحد |
| `scheduler.maxHeavy` | رقم | `3` | 0-16 | مساعدو Opus وFable في وقت واحد |
| `scheduler.batchMax` | رقم | `3` | 1-10 | عمليات الدمج لكل فحص MAIN |
| `scheduler.timeCapMs` | رقم | `50` | 1-1000 | الوقت المتاح للحساب بالملي ثانية |
| `scheduler.impact` | كائن أرقام من 0 فأكثر | `{"agent": 1, "gateFast": 2, "gateFull": 3.5, "deploy": 0.5}` | | الحمل الذي يضيفه كل نشاط |
| `scheduler.budget` | كائن: نموذج إلى دولارات فوق 0 | لا يوجد | | ميزانية أسبوعية لكل نموذج (`opus`، `sonnet`، …) مقابل التكلفة التقديرية لآخر 7 أيام |
| `scheduler.costPerRun` | كائن: نموذج إلى دولارات | `{"haiku": 0.3, "sonnet": 1.5, "opus": 12, "fable": 10}` | | التكلفة المتوقعة لتشغيل واحد، وتستخدم مع الميزانية فقط |
| `scheduler.areaPaths` | كائن: منطقة إلى بدايات مسارات | `{}` | | الملفات التابعة لوسم `area:`، إضافة إلى ما يتعلم من عمليات الدمج |
| `scheduler.learning.mode` | `"shadow"`، `"on"`، `"frozen"`، `"off"` | `"shadow"` | | `shadow`: تسجل القيم المتعلمة ولا تستخدم. `on`: تؤثر في الاقتراحات. `frozen`: لا تستخدم. `off`: لا يجمع شيء |
| `scheduler.learning.shadowHours` | رقم | `24` | 1-720 | ساعات المراقبة قبل أن يعلن أن التعلم جاهز |

### `requests`، `usage`، `pages`

| المفتاح | النوع | الافتراضي | مثال | المعنى |
| --- | --- | --- | --- | --- |
| `requests.staleAfterHours` | رقم أكبر من 0 | `6` | `12` | الضغطة التي تبقى بلا رد هذه المدة تسرد قديمة ولا تعود تحجز بطاقتها: ضغطة جديدة تحل محلها |
| `ownerSteps` | قيمة منطقية أو كائن | `true` | `false` | فحص خطاف Stop لما تتركه الرسالة الختامية للمالك: خطوة أو أمر ينتظره أو عرض دون بطاقة، وعمل مؤجل دون مهمة. `false` أو `{ "enabled": false }` يوقفه |
| `ownerSteps.verbs` | `{ "ar": [...], "en": [...] }` | لا يوجد | `{ "en": ["reboot"] }` | أفعال تُضاف إلى الأفعال المدمجة (الكلمة الأولى من السطر يجب أن تكون منها) |
| `ownerSteps.skipVerbs` | `{ "ar": [...], "en": [...] }` | لا يوجد | `{ "en": ["keep"] }` | أفعال مدمجة لا تُحتسب أبدًا في هذا المشروع |
| `dispatchReminder` | قيمة منطقية أو كائن | `true` | `false` | تذكير الجلسة الرئيسية حين تعدل ملفات المشروع بنفسها بدل أن تكلف مساعدا، مرة واحدة على الأكثر كل 30 دقيقة في الجلسة. `false` أو `{ "enabled": false }` يوقفه |
| `usage.enabled` | قيمة منطقية | `true` | `false` | إحصاء التوكنات لكل نموذج |
| `usage.pricesFile` | مسار | لا يوجد | `"prices.json"` | ملف أسعار محلي بصيغة LiteLLM، لتقدير التكلفة ([USAGE.md](../USAGE.md)، بالإنجليزية) |
| `pricing` | `false` أو كائن | `{}` (الأسعار المعلنة المدمجة) | `{ "claude-opus-5-5": { "input": 4, "output": 20, "cacheWrite": 5, "cacheRead": 0.2 } }` | أسعار تقدير التكلفة بالدولار الأمريكي لكل مليون توكن، لكل معرف نموذج. المدخل يستبدل السعر المدمج لذلك النموذج أو يضيف نموذجا، والأرقام الأربعة مطلوبة كلها. والقيمة `false` توقف التقدير. وله الأولوية على `usage.pricesFile` |
| `notifications` | قيمة منطقية | `true` | `false` | القيمة `false` تزيل جرس إشعارات سطح المكتب من الصفحة |
| `net.enabled` | قيمة منطقية | `true` | `false` | القيمة `false` (أو `"net": false`) تزيل أيقونة الاتصال بالإنترنت من شريحة الرأس وتوقف قياسها. وهي مفعلة افتراضيا فيرسل الخادم أمر `ping` واحدا إلى 1.1.1.1 كل 10 ثوان، ولا يخرج من الجهاز شيء غيره |
| `pages.map` | مسار | لا يوجد | `"map.html"` | صفحة إضافية اختيارية من عندك، تقدم على `/map` ([مثال](../../examples/demo/map.html)) |

يوجد مفتاح آخر هو `root`، ولا يقبل إلا في ملف يسميه `MONITOR_CONFIG`: يحدد جذر المشروع عندما يكون ملف الإعدادات في مكان آخر (الاختبارات، نسخ إعادة العرض).

## 2. الأوامر

`agentdesk <command> [args]`. داخل جلسة فعلت فيها الإضافة يكون الأمر على PATH أداة Bash. وفي غير ذلك نفذ `node <repository>/plugin/bin/agentdesk`. كل أمر يعمل على المشروع الذي يملك مجلد العمل. `dockstrator` اسم بديل باق من قبل تغيير الاسم، ويطبع ملاحظة.

| الأمر | ما يفعله | مثال |
| --- | --- | --- |
| `init --name <name> --port <port> [--repo <dir>] [--title "<title>"] [--language ar\|en]` | ينشئ `.claude/monitor.json` في المجلد الحالي. يجب أن يكون المنفذ بين 1024 و65535 وأن يكون غير مستعمل: يرفض الأمر منفذا يستمع عليه برنامج، أو منفذا تذكره إعدادات مجلد مجاور (مشروع شقيق لا يعمل الآن)، ويقترح منفذا شاغرا بدلا منه | `agentdesk init --name my-app --port 6400 --language en` |
| `start` | يشغل الخادم ومراقب المنظف منفصلين عن الطرفية. يرفض منفذا يشغله شيء آخر. نفذه خارج sandbox | `agentdesk start` |
| `stop` | يوقف ما شغله `start` لهذا المشروع، ولا شيء غيره | `agentdesk stop` |
| `restart` | `stop` ثم `start`، ثم ينتظر حتى تجيب بيانات الصفحة | `agentdesk restart` |
| `status` | المشروع، والجذر، والإعدادات، ومجلد الحالة، والرابط، وهل يعمل الخادم والمنظف، والطلبات المفتوحة والقديمة. رمز الخروج 0 إذا كان خادم هذا المشروع يعمل، و2 إذا لم يكن أي خادم يعمل، و3 إذا كان برنامج آخر يشغل المنفذ (`PORT CONFLICT`) | `agentdesk status` |
| `serve` | يشغل الخادم في الواجهة | `agentdesk serve` |
| `watch` | يطبع ضغطاتك فور وصولها (أسطر `NEW` و`OPEN` و`DONE` و`UNVERIFIED`)، سطرا واحدا لكل ضغطة: `NEW <id> <type> <target> <choice> "<note>"`، ويضاف ` note: "<typed note>"` إذا اخترت خيارا مع ملاحظة، و`NEW <id> note <decision> "<typed note>"` للملاحظة المرسلة وحدها. النص سلسلة JSON، ففاصل السطر يظهر `\n`. مع `--once`: ينتظر حتى يوجد طلب معلق واحد على الأقل (ومنها المعلقة عند البدء)، ثم يطبع الدفعة وينتهي بالرمز 0؛ شغله بأمر Bash مع `run_in_background` ومن جديد بعد كل دفعة. ومن دون `--once` يبث ولا ينتهي من تلقاء نفسه | `agentdesk watch --once` |
| `feed "<text>" [--kind info\|done\|warn\|need] [--ref <id>]` | ينشر سطر خبر واحدا، 300 حرف على الأكثر. النص الوارد بعد `--` منفردة يعد نصا مهما كان شكله | `agentdesk feed "TASK-12 merged" --kind done --ref TASK-12` |
| `card decision '<json>'` | ينشئ بطاقة قرار (يحتاج إلى الأمر `backlog`). يطبع الرقم الجديد | `agentdesk card decision '{"title":"Which chart library?","summary":"Two charts are needed.","options":[{"label":"Small SVG helper","effect":"No dependency"},{"label":"Full library","effect":"Adds 60 KB"}],"recommend":"Small SVG helper"}'` |
| `card details '<json>'` | يكتب شرح قرار أو مهمة أو مسودة موجودة. المسودة `DRAFT-n` تحتاج كذلك إلى قيمة `title` المطابقة تماما | `agentdesk card details '{"id":"TASK-12","summary":"…","options":[],"recommend":"…"}'` |
| `card suggestion-start '<json>'` | يحول مسودة مقترح إلى مهمة ويطبع رقم المهمة الجديد | `agentdesk card suggestion-start '{"id":"DRAFT-3"}'` |
| `card action-open '<json>'` | يفتح بطاقة خطوة، أو سؤالا مع `"question": true`. الحقول: `id`، `title`، `detail`، `command`، `risk`، `question`، `delegatable` | `agentdesk card action-open '{"id":"renew-key","title":"Renew the staging API key","detail":"…","risk":"Staging stops on Friday","delegatable":false}'` |
| `card action-done '<json>'` | يغلق بطاقة خطوة | `agentdesk card action-done '{"id":"renew-key"}'` |
| `card request-close '<json>'` | يرد على ضغطة: `picked`، ثم `done` أو `rejected`، مع رسالة قصيرة | `agentdesk card request-close '{"id":"9c1d…","status":"done","message":"Started TASK-12"}'` |
| `gate <TASK-n\|MAIN> [checkout] [--no-stream\|--events-only]` | يشغل الفحص ويسجله. رمز الخروج 0 عند النجاح. نفذه خارج sandbox. يطبع أسطر `GATE-STEP <step>` و`GATE-FAIL <lane> <file>:<line> <test name>` و`GATE-DONE passed\|failed <seconds>` (منذ 0.2.2). الخيار `--events-only` يطبع هذه فقط على stdout والباقي على stderr لأداة Monitor، و`--no-stream` لا يطبع منها شيئا | `agentdesk gate TASK-12 worktrees/TASK-12` |
| `deploy <release> <commit> [backupStamp]` | يسجل نشرا مكتملا | `agentdesk deploy 2026-11-19-main abc1234` |
| `janitor [--apply\|--watch]` | تشغيل تجريبي افتراضيا. `--apply` يغلق المتروك. `--watch` يكرر كل 5 دقائق | `agentdesk janitor --apply` |
| `janitor --claim <pid\|udid> [--note "who"]` | يسجل أن هذا المشروع بدأ عملية أو محاكيا | `agentdesk janitor --claim 43122 --note "TASK-12 browser test"` |
| `agent <id> <role> <status> [task] ["note"] [--model m]` | يضبط صف مساعد يدويا. الأدوار: `planner`، `executor`، `reviewer`، `researcher`. الحالات: `working`، `done`، `failed`، `stopped` | `agentdesk agent exec-task-12-a1b2c3 executor stopped TASK-12 "cancelled"` |
| `agent <id>\|--row <rowKey>\|--task TASK-n\|--agent <agentId>\|--match "<words>" [--progress <0-100>] [--step "<now doing>"] [--expect <1-360>] [--waiting-on TASK-n\|none] [--verdict pass\|changes]` | يحدث صفا موجودا، مع خيار واحد على الأقل. يأخذ `--row` مفتاح الصف الذي أضافه الملحق في آخر تعليمات المساعد (`AgentDesk row key: r-…`)، والحكم له على `--task` / `--agent` / `--match` إذا جاءت معه. يجد `--task` أحدث مساعد عامل في المهمة، ويجد `--match` صف العمل الوحيد الذي تحتوي ملاحظته الكلمات. `--progress` و`--step` يحلان محل تقدير الصفحة (المعلم بالرمز ≈)، و`--expect` يحدد الدقائق المتوقعة للتشغيل، و`--waiting-on` يذكر المهمة التي تنتظرها هذه، و`--verdict` يسجل حكم مراجع (على صفوف المراجعين فقط) | `agentdesk agent --task TASK-12 --progress 40 --step "writing the tests"` |
| `usage [--json\|--no-scan\|--reset]` | التوكنات لكل نموذج. `--reset` يعيد الإحصاء من سجلات الجلسات التي ما زالت موجودة ومعها تكلفة تقديرية بأسعار API المعلنة | `agentdesk usage --json` |
| `state-set <file> <key> '<json>'` | تعديل محمي بقفل لملف حالة (`agents`، `details`، `user-actions`، `deploy`، `checks`، `gate-cache`). وكذلك `--patch <key.field> '<json>'` و`--delete <key>`. ملاذ أخير | `agentdesk state-set user-actions --patch renew-key.title '"Renew the key today"'` |
| `help` | يسرد الأوامر | `agentdesk help` |

سكربتان مساعدان في المستودع، ليسا جزءا من الإضافة:

| السكربت | ما يفعله |
| --- | --- |
| `node scripts/make-demo.js <new folder> [--port n] [--language en\|ar]` | يبني مشروعا مصطنعا لمشاهدة الصفحة به |
| `scripts/export-clean.sh [target] [ref]` | ينسخ الملفات المتتبعة إلى مجلد جديد فيه commit واحد ومؤلف محايد، ويتحقق من خلو النسخة مما لا يجوز نشره |

## 3. أوامر slash والمهارة

| الاسم | ما يفعله |
| --- | --- |
| `/agentdesk:init <name> <port>` | ينفذ `agentdesk init`، ويعرض الملف وما يحتاج إلى تعديل |
| `/agentdesk:start` | يشغل لوحة المتابعة ويجهز مراقب الأزرار |
| `/agentdesk:status` | يعرض نتيجة `agentdesk status` |
| `/agentdesk:stop` | يوقف لوحة المتابعة ومهمة المراقب |
| المهارة `agentdesk:coordinator` | إجراء المنسق: بدء الجلسة، والمساعدون، ومسار العمل، وأسطر الأخبار، والبطاقات، وإغلاق الطلبات، والمنظف بعد كل تسليم. قواعد المشروع في `CLAUDE.md` مقدمة عليه |

## 4. أدوات MCP

خادم MCP الخاص بالإضافة اسمه `monitor`، فالاسم الكامل للأداة هو `mcp__plugin_agentdesk_monitor__<tool>`. كل أداة تعمل على مشروع الجلسة، وتعيد خطأ في مشروع بلا إعدادات.

| الأداة | المعطيات (الإلزامية بخط عريض) | ما تفعله |
| --- | --- | --- |
| `monitor_status` | لا يوجد | المشروع، والرابط، والجذر، ومجلد الحالة، وأرقام المساعدين العاملين، و`openRequests` و`staleRequests` |
| `monitor_feed` | **`text`**، `kind` (`info`، `done`، `warn`، `need`)، `ref` | تنشر سطر خبر واحدا |
| `monitor_agents` | لا يوجد | أحدث 40 صفا للمساعدين، والعاملون أولا |
| `monitor_agent` | **`role`**، **`status`**، `id` أو `agentId`، `task`، `note`، `model`، `expectedMinutes` (1-360)، `waitingOn` (`TASK-n` أو `none`) | تصحح صف مساعد أو تكمله: ما لا تستطيع hooks معرفته (فشل، توقف، المهمة التي تنتظرها الآن) |
| `monitor_progress` | `progress` (0-100) أو `expectedMinutes` (1-360) أو `waitingOn` (`TASK-n` أو `none`)، واحد منها أو أكثر، و`row` أو واحد من `id` / `agentId` / `task` / `match`، و`step` | تقدم المساعد كما يبلغ به هو وما يفعله الآن؛ تعرضه الصفحة بدل تقديرها. و`row` مفتاح الصف في آخر تعليمات المساعد، والحكم له على `task` و`match`، ولا يُرجع إليهما إلا إذا لم يحمله أي صف. و`expectedMinutes` المدة المتوقعة للتشغيل يحددها المنسق. و`waitingOn` المهمة التي تنتظرها هذه المهمة بعد اكتمال عملها (تقبل على صف منته أيضا) |
| `monitor_review_verdict` | **`verdict`** (`pass`، `changes`)، وواحد من `id` / `agentId` / `task` / `match` | تسجل حكم المراجع على صفه، ويتعلم منه المجدول |
| `monitor_sched_why` | **`item`** (`TASK-n`، `MAIN`، `DEPLOY`)، **`code`** (`owner`، `rule`، `unseen`، `order`، `model`)، `note` | تذكر سبب عدم اتباع اقتراح. تغذي بيانات التعلم فقط |
| `monitor_decision_create` | **`title`**، **`summary`**، `options` (`[{label, effect}]`)، `recommend` | تنشئ بطاقة قرار |
| `monitor_card_details` | **`id`**، **`summary`**، `options`، `recommend`، `title` (للمسودة `DRAFT-n`) | تكتب شرح قرار أو مهمة أو مسودة |
| `monitor_suggestion_start` | **`id`** (`DRAFT-n`)، `title` | تحول مقترحا إلى مهمة وتعيد `TASK-n` |
| `monitor_user_action_open` | **`id`**، **`title`**، `detail`، `command`، `risk`، `question`، `delegatable` | تفتح بطاقة خطوة أو سؤالا |
| `monitor_user_action_done` | **`id`** | تغلق بطاقة خطوة |
| `monitor_request_close` | **`id`**، **`status`** (`picked`، `done`، `rejected`)، `message` | ترد على إحدى ضغطاتك |
| `monitor_record_deploy` | **`release`**، **`commit`**، `backupStamp` | تسجل نشرا مكتملا |
| `monitor_usage` | لا يوجد | التوكنات لكل نموذج بصيغة JSON، ومعها التكلفة التقديرية (`costUsd`) لكل نموذج وللمجموع، وتاريخ مراجعة الأسعار، وملاحظة بأنها ليست فاتورة |

أمثلة، كما يستدعيها المنسق:

```json
{ "tool": "monitor_feed", "arguments": { "text": "TASK-12 passed its gate and is merged", "kind": "done", "ref": "TASK-12" } }
```

```json
{ "tool": "monitor_decision_create", "arguments": {
  "title": "Which chart library for the reports page?",
  "summary": "The page needs two charts: orders per day and revenue per category.",
  "options": [
    { "label": "A small SVG helper", "effect": "No new dependency, about one day of work." },
    { "label": "A full chart library", "effect": "Ready in an hour, adds about 60 KB." }
  ],
  "recommend": "The small SVG helper: the page stays light."
} }
```

```json
{ "tool": "monitor_user_action_open", "arguments": { "id": "pick-launch-day", "title": "Which day should the new sign-up flow go live?", "question": true } }
```

```json
{ "tool": "monitor_request_close", "arguments": { "id": "9c1d0e5f2a7b4c66", "status": "picked" } }
{ "tool": "monitor_request_close", "arguments": { "id": "9c1d0e5f2a7b4c66", "status": "done", "message": "Going with the SVG helper; TASK-12 created" } }
```

```json
{ "tool": "monitor_agent", "arguments": { "agentId": "a1b2c3d4e5f6", "role": "executor", "status": "stopped", "note": "Cancelled by the owner" } }
```

```json
{ "tool": "monitor_record_deploy", "arguments": { "release": "2026-11-19-main-abc1234", "commit": "abc1234" } }
```

ليستدعيها المنسق من دون طلب إذن في كل مرة، اسمح بها في إعدادات المشروع:

```json
{ "permissions": { "allow": ["mcp__plugin_agentdesk_monitor__*"] } }
```

## 5. متغيرات البيئة

| المتغير | من يستخدمه | المعنى |
| --- | --- | --- |
| `MONITOR_CONFIG` | الأوامر | يسمي ملف الإعدادات صراحة بدل البحث من مجلد العمل. ملف كهذا وحده يجوز له أن يحدد `root` أو أن يجعل مجلداته خارج المشروع. تتجاهله hooks |
| `AGENTDESK_HOOKS_USE_MONITOR_CONFIG=1` | hooks | يجعل hooks تلتزم بالمتغير `MONITOR_CONFIG` أيضا (الاختبارات). الاسم القديم `DOCKSTRATOR_HOOKS_USE_MONITOR_CONFIG` ما زال يقرأ |
| `CLAUDE_PROJECT_DIR` | hooks، خادم MCP، الأوامر | يحدده Claude Code. تعثر hooks والأدوات على المشروع منه |
| `AGENTDESK_SESSION_GUARD=0` | hooks | يوقف تذكيرات حارس الجلسة: النقرات المعلقة، ومراقب الأزرار، والأسئلة والخطوات بلا بطاقة، وسطر الصحة الذي يذكر الأخطاء الجديدة في `logs/hooks.log` عند كل طلب. وتبقى صفوف المهام الخلفية تسجل |
| `MONITOR_STATE_DIR` | الخادم | يقرأ مجلد حالة آخر: نسخة إعادة عرض على منفذ اختبار. لا تؤرشف شيئا ولا تمسح الاستهلاك |
| `MONITOR_INDEX` | الخادم | يقدم ملف صفحة آخر من مجلد لوحة المتابعة (معاينة تغيير في الصفحة على منفذ اختبار) |
| `MONITOR_TRANSCRIPTS_DIR` | الاستهلاك | المكان الذي تقرأ منه سجلات الجلسات، بدل مجلد Claude Code نفسه |
| `CLAUDE_CONFIG_DIR` | الاستهلاك | مجلد إعدادات Claude Code، إذا لم يكن `~/.claude` |
| `VERIFY_LANE=fast\|full` | الفحص | يفرض مسارا |
| `VERIFY_NO_CACHE=1` | الفحص | يشغل الفحص حتى إذا سبق أن نجحت الشجرة |
| `VERIFY_TIMEOUT_S` | الفحص | يتجاوز قيمة `gate.timeoutSeconds` (`0` = بلا حد) |
| `VERIFY_LOCK_WAIT_S` | الفحص | مدة انتظار فحص آخر (الافتراضي 900، و`0` يرفض فورا) |
| `VERIFY_BROWSER_WAIT_S` | الفحص | أقصى مدة لانتظار مسار الفحص الكامل أو قفل المتصفح، تُحسب من بداية ذلك الانتظار (الافتراضي 2700، و`0` يرفض فورا). فحص `MAIN` ينتظر انخفاض الحمل أولا ثم يأخذ المسار الكامل |
| `VERIFY_NO_PREFLIGHT=1` | الفحص | يتخطى جولة المنظف قبل الفحص |
| `VERIFY_LOAD_MAX` | الفحص | فحص `MAIN` ينتظر ما دام متوسط الحمل لآخر دقيقة فوق هذه القيمة (الافتراضي 10، و`0` لا ينتظر أبدا) |
| `VERIFY_LOAD_WAIT_S` | الفحص | أطول مدة لهذا الانتظار، ثم يعمل على أي حال (الافتراضي 600) |
| `VERIFY_LOAD_POLL_S` | الفحص | كل كم ثانية ينظر إلى الحمل أثناء الانتظار (الافتراضي 30) |
| `VERIFY_NO_CAFFEINATE=1` | الفحص | على macOS، لا يشغل `caffeinate -i -s -w <gate pid>` |
| `VERIFY_BACKGROUND_QOS=1` | الفحص | اختياري. مع القيمة `1` أو `true` أو `on` أو `yes` (بأي حالة أحرف) تعمل أوامر اختبار الفحص بأولوية خلفية (على macOS `taskpolicy -b` وفي غيره `nice -n 10`، وترثها العمليات الفرعية وكروم وNext) ليبقى الجهاز صالحًا للاستخدام أثناء الفحص. عند عدم ضبطه أو مع أي قيمة أخرى تعمل بالأولوية العادية. هو مطفأ افتراضيًا لأن أثره على الاختبارات ذات المهل الضيقة لم يُقَس بعد؛ سطر `priority:` في سجل الفحص يبيّن الوضع |
| `TEST_DIR` | `test/test-names.test.js` | مجلد اختبارات مشروع، للتحقق من اكتمال خريطة أسماء اختباراته |

## 6. نقاط HTTP المحلية

تستخدمها الصفحة. يستمع الخادم على `127.0.0.1:<port>` فقط (الحلقة المحلية IPv4، وكل عنوان يطبعه يستخدم `127.0.0.1` لأن `localhost` قد يشير أولا إلى `::1`)، ويرفض كل `Host` ليس `127.0.0.1:<port>` أو `localhost:<port>`. ليست API عاما، وقد تتغير بين الإصدارات.

| النقطة | الطريقة | الرد |
| --- | --- | --- |
| `/` | GET، HEAD | الصفحة. تضع رمز الضغطات في ملف تعريف الارتباط `agentdesk_token_<port>` (`HttpOnly` و`SameSite=Strict` و`Path=/`). الرمز جديد عند كل تشغيل للخادم ولا يرسل أبدا في رد JSON أو في ترويسة. وتقرؤه الأدوات المحلية العاملة باسم المالك من الملف `<stateDir>/action-token` (بالصلاحيات `0600`، ويعاد كتابته عند كل تشغيل). وبعد إعادة التشغيل تطلب الصفحة المفتوحة `HEAD /` مرة واحدة ثم ترسل الضغطة من جديد |
| `/api/whoami` | GET | `{ project, root, port, pid }`: أي مشروع يرد على هذا المنفذ |
| `/api/state` | GET | كل ما تعرضه الصفحة: المهام، والقرارات، وبطاقات الخطوات، والمقترحات، والمساعدون، والأخبار، والطلبات، ومسار العمل، والنشر، والجهاز، والاستهلاك. `?since=<rev>` يرد بالقيمة `{ unchanged: true }` عندما لا يتغير شيء. كل قرار وبطاقة خطوة ومقترح يحمل `fp`، وهي بصمة من 16 رمزا ست عشريا (بادئة sha256) لعنوانه وملخصه وخياراته (العناوين والآثار) |
| `/api/schedule`، `/api/schedule/compare`، `/api/schedule/learned` | GET | الاقتراح التالي مع وقت الانتهاء المتوقع؛ والمقترح مقابل ما جرى؛ وما تعلمه المجدول |
| `/api/gates` | GET | الفحوص الجارية والأخيرة مع اختباراتها. القيمة `?limit=<n>` تحدد عدد الفحوص الأخيرة (من 1 إلى 60) |
| `/api/feed?before=<at>&id=<id>&limit=<n>` | GET | الأخبار الأقدم من الخبر المذكور (ولا يزال `skip=<n>` يعمل) |
| `/api/item/<id>` | GET | تفاصيل مهمة أو قرار أو خطوة أو مقترح |
| `/api/requests/issued?ids=…` | GET | ما سجله الخادم لأرقام الطلبات تلك (تحقق المراقب) |
| `/api/action` | POST | يسجل ضغطة. يحتاج إلى `Origin` الخاص بالصفحة، والترويسة `X-AgentDesk: 1`، والرمز الحالي: ملف تعريف الارتباط الخاص بالصفحة، أو الترويسة `X-Monitor-Token` بمحتوى الملف `action-token`. والرمز الخاطئ أو القديم يرد عليه بالرمز 403 والخطأ `stale token`. الجسم: `type` و`target`، و`choice` و`note` و`comment` حيث تنطبق. والضغطة على بطاقة قرار أو خطوة أو مقترح تحمل أيضا `fp`، وهي البصمة التي تلقتها الصفحة مع البطاقة: يرد الخادم بالرمز 400 والخطأ `card changed` إذا تغير نص البطاقة بعدها، وبالخطأ `reload the page` إذا غابت `fp` (صفحة فتحت قبل هذا التحقق). `comment` هو ملاحظة المالك المكتوبة على قرار (نص عادي من 1 إلى 2000 حرف بعد حذف المسافات الطرفية)، ويقبل مع `decide` ومع `note`، وهو نوع الملاحظة المرسلة وحدها: لا يحسم شيئا ولا يقفل البطاقة ولا يظهر في `requests` (أحدث ملاحظة لكل قرار مفتوح في `notes`) |
| `/map`، `/api/map/points`، `/api/map/area` | GET، POST | فقط عندما يحدد `pages.map`. تضع `/map` ملف تعريف الارتباط نفسه الذي تضعه `/`، ويحتاج POST إلى `/api/map/area` إلى `Origin` الخاص بالصفحة و`X-AgentDesk: 1` وذلك الرمز. ولم تعد ردود GET من `/api/map/*` تحمل `X-Monitor-Token` |

</div>
