<div dir="rtl">

# مرجع AgentDesk

[English](../REFERENCE.md) · [README](../../README.ar.md) · [الدليل](GUIDE.md)

أي الأسماء في هذه الصفحة تبقى كما هي من إصدار إلى آخر: [الثبات](#7-الثبات).

1. [ملف الإعدادات](#1-ملف-الإعدادات)
2. [الأوامر](#2-الأوامر)
3. [أوامر slash والمهارة](#3-أوامر-slash-والمهارة)
4. [أدوات MCP](#4-أدوات-mcp)
5. [متغيرات البيئة](#5-متغيرات-البيئة)
6. [نقاط HTTP المحلية](#6-نقاط-http-المحلية)
7. [الثبات](#7-الثبات)

## 1. ملف الإعدادات

`<project root>/.claude/monitor.json`. لكل مشروع ملف واحد. المفتاحان `name` و`port` وحدهما إلزاميان. تذكر الأوامر `init` و`start` و`status` كل مفتاح لا تعرفه. أما `$schema` والمفاتيح التي تبدأ بالرموز `//` أو `_` أو `#` فتعد تعليقات.

المسارات نسبية إلى جذر المشروع (المجلد الذي يحتوي على `.claude/`)، ما عدا `backlogDir` و`gate.testDir` فهما نسبيان إلى `repo`. المفاتيح `repo` و`worktreesDir` و`stateDir` و`archiveDir` و`backlogDir` و`gate.testDir` و`gate.testNames` و`usage.pricesFile` و`pages.map` يجب أن تبقى داخل جذر المشروع (`repo` و`worktreesDir` منذ 0.2.1). وتتبع الروابط الرمزية قبل هذا التحقق (منذ 0.2.45): المجلد الذي يؤدي إلى الخارج، أو الرابط داخل مجلد الحالة أو الأرشيف حيث تكتب لوحة المتابعة، يرفض مع ذكر السبب. الملف الذي يسميه `AGENTDESK_CONFIG` غير مقيد. يرفض مجلد المنزل وما يحيط به من مجلدات وجذر القرص جذرا للمشروع. أي تغيير في الملف يسري عند إعادة تشغيل الخادم (`agentdesk stop` ثم `agentdesk start`). أما الأوامر فتقرؤه في كل تشغيل.

يجوز أن تكتب أرقام `scheduler` و`requests.staleAfterHours` نصوصا أيضا (`"10"`): فتحتسب أرقاما. ورقم المجدول الذي ليس رقما، أو الخارج عن مداه، يرجع إلى قيمته الافتراضية. أما `true` أو `false` بين علامتي تنصيص فلا تحتسب: تبقى القيمة الافتراضية للمفتاح، وتنبه إلى ذلك الأوامر `init` و`start` و`status` في `openInBrowser` و`notifications` و`statusFromEvents` و`usage.enabled` و`net` و`janitor.mainCheckoutGateOnly`. و`janitor.enabled` بين علامتي تنصيص خطأ.

يوجد مثال كامل في [`examples/demo/monitor.json`](../../examples/demo/monitor.json).

### المستوى الأعلى

| المفتاح | النوع | الافتراضي | مثال | المعنى |
| --- | --- | --- | --- | --- |
| `name` | نص، إلزامي | لا يوجد | `"my-app"` | اسم المشروع. يظهر في مخرجات الأوامر ويستخدم في العنوان الافتراضي |
| `port` | عدد صحيح 1024-65535، إلزامي | لا يوجد | `6400` | المنفذ الخاص بالمشروع. يرتبط الخادم بالعنوان `127.0.0.1` فقط. لا يجوز أن يتشارك مشروعان منفذا واحدا |
| `title` | نص | `"AgentDesk - <name>"` | `"AgentDesk - My app"` | عنوان تبويب المتصفح. والعنوان `X - AgentDesk` يعرض `AgentDesk - X` |
| `language` | `"en"` أو `"ar"` | `"en"` | `"ar"` | اللغة الافتراضية للصفحة (يستطيع كل مشاهد تبديلها)، ولغة أسطر الأخبار التي يكتبها المنظف وحارس الحالة. القيمة `AR` أو `ar-SA` تعد `ar`، واللغة التي ليست في AgentDesk تعد `en` |
| `openInBrowser` | قيمة منطقية | `true` | `false` | `true`: يبقي الأمران `init` و`start` مدخلا للوحة المتابعة في الملف `.claude/launch.json`، وتذكر الملاحظة عند بدء الجلسة اسم هذا المدخل، وبعد `/agentdesk:start` أو مع مهارة المنسق يفتح Claude الصفحة في لوحة المتصفح داخل تطبيق Claude لسطح المكتب. و`false` يوقف ذلك كله |
| `repo` | مسار | `"."` | `"app"` | نسخة عمل git الرئيسية، إذا لم تكن جذر المشروع |
| `backlogDir` | مسار نسبي إلى `repo` | `"backlog"` | `"docs/backlog"` | مجلد Backlog.md. إذا لم يضبط ولم يوجد مجلد `backlog` استعمل `.backlog` أو المجلد المذكور في `backlog.config.yml` إن وجد |
| `worktreesDir` | مسار | `"worktrees"` | `"wt"` | مكان كل worktree للمهام. المجلد المسمى `TASK-12` هناك يخص تلك المهمة |
| `mainBranch` | نص | `"main"` | `"trunk"` | الفرع الذي تصل إليه عمليات الدمج |
| `stateDir` | مسار | `".monitor/state"` | `"monitor/state"` | مجلد الحالة ([الدليل، القسم 10](GUIDE.md#10-مجلد-الحالة-ملفا-ملفا)) |
| `archiveDir` | مسار | `archive` بجانب مجلد الحالة (`.monitor/archive`) | `"monitor/archive"` | المكان الذي تنقل إليه الأخبار القديمة والطلبات والسجلات |
| `protectedPorts` | قائمة منافذ 1024-65535 | `[]` | `[6420]` | منافذ إضافية لا يمسها المنظف أبدا، مثل لوحة Backlog.md. المنفذ الخاص بالمشروع محمي دائما. وأي قيمة أخرى في القائمة خطأ في الإعدادات |
| `permanentWorktrees` | قائمة أسماء | `[]` | `["deploy"]` | مجلدات worktree لا تزال أبدا ولا تسرد ضمن المساعدين |
| `remoteHosts` | قائمة أسماء مضيفين | `[]` | `["app.example.com"]` | المهمة الخلفية التي يذكر أمرها أحد هذه المضيفين تظهر بأيقونة الخادم (Linux) بدل الأيقونة المحلية. أما صفوف النشر ومهام `systemd-run` والأوامر التي تستعمل `ssh` أو `scp` أو `sftp` أو `rsync` إلى جهاز بعيد فتظهر دائما مهام خادم |
| `statusFromEvents` | قيمة منطقية | `true` | `false` | عند تأكيد إطلاق منفذ تنتقل حالة مهمته في ملف Backlog من To Do إلى In Progress. و`false` يوقف ذلك |

**حالة المهمة من الأحداث.** عندما يؤكد المسجل إطلاق منفذ (وكيل تنفيذ يبدأ وصفه بمعرف المهمة، مثل `TASK-9 build the export`) يغير حالة تلك المهمة في Backlog من To Do إلى In Progress. هذه النقلة وحدها، وفقط في لوحة حالاتها تشمل In Progress: أي حالة أخرى تبقى كما هي، ويبقى Done خطوة المنسق، لأن المهمة تنتهي حين تصلك نتيجتها. لا يكتب إلا ملف المهمة في نسخة العمل الرئيسية، ولا يكتب أبدا ما دام أمر `backlog` يعمل في المشروع (يحاول مرة أخرى عند الحدث التالي لوكيل)، ولا يكتب للمهمة إلا مرة واحدة: الحالة التي تضعها يدويا بعد ذلك لا تتغير مرة أخرى، ويظهر في صف المهمة وسم بأنها مختلفة. وما دامت المهمة In Progress بعد انتهاء منفذها، يقول صفها إنها انتهت ولم تسلم بعد. لا يرى العمل الذي يتم بلا وكيل. تحفظ النقلات في `task-status.json` في مجلد الحالة. و`statusFromEvents: false` يوقف ذلك.

### `gate`

| المفتاح | النوع | الافتراضي | مثال | المعنى |
| --- | --- | --- | --- | --- |
| `gate.lanes.full.command` | نص | `"npm run verify"` | `"npm test"` | أمر الفحص الكامل (`MAIN` وكل رقم ليس مهمة). والمسار `full` من دونه يبقى على الأمر المدمج |
| `gate.lanes.fast.command` | نص | لا يوجد مسار سريع | `"npm run test:fast"` | أمر أسرع اختياري لفحوص `TASK-n` |
| `gate.lanes.<lane>.usualSeconds` | رقم | `300` (`360` للمسار الكامل المدمج) | `40` | المدة المعتادة للمسار، لشريط الوقت. قيمة ابتدائية فقط: بعد 3 تشغيلات ناجحة يستخدم وسيط آخر 5 |
| `gate.lanes.<lane>.requiresScript` | نص | `""` | `"test:fast"` | سكربت npm يجب أن يوجد في نسخة العمل ليعمل هذا المسار. إذا غاب يعمل المسار الكامل (ولذلك لا يغير شيئا في `full`، وتقول ذلك أوامر `init` و`start` و`status`) |
| `gate.lanes.<lane>.planCommand` | نص | `""` | `"node scripts/test-lane.js plan touched"` | يعمل في نسخة العمل قبل أي مسار غير الكامل. آخر سطر يطبعه هو `{"browserFiles": [...]}`. إذا كانت القائمة غير فارغة، أو تعذرت قراءة الخطة (أو استغرقت أكثر من 120 ثانية)، يأخذ الفحص قفل المتصفح للمشروع: ينتظر الفحص الكامل الجاري، والفحص الكامل ينتظره. الفحص بقائمة فارغة أو بلا planCommand لا يأخذ القفل. ولا أثر له في `full`، وتقول ذلك أوامر `init` و`start` و`status` |
| `gate.lanes.<lane>.explain` | نص | `""` | `"Lint and unit tests"` | وصف حر للمسار، يظهر تلميحا على الصفحة وتعيده النقطة `/api/gates` |
| `gate.testDir` | مسار نسبي إلى `repo` | `"test"` | `"tests"` | مجلد الاختبارات، ويستخدم لعد الاختبارات ولمعرفة ملف الاختبار الفاشل وسطره |
| `gate.jobCommands` | قائمة نصوص | `[]` | `["\\bpnpm (run )?test\\b", "\\bpytest\\b"]` | تعابير نمطية لأوامر الفحص الخاصة بالمشروع. أمر Bash خلفي من الجلسة الرئيسية يطابق أحدها يصبح صف فحص على اللوحة، مثل `agentdesk gate MAIN` (منذ 0.2.1). يسجل المهمة فقط، أما عدادات الفحص فمن `agentdesk gate`. لكل تعبير 100 مللي ثانية مع الأمر الواحد (و250 لها مجتمعة)، وما يحتاج وقتا أطول يوقف ويعد غير مطابق ويذكر في `logs/hooks.log` داخل مجلد الحالة. والمدخل الأطول من 200 حرف، أو الذي ليس تعبيرا صحيحا، خطأ في الإعدادات |
| `gate.testNames` | مسار | لا يوجد | `"test-names.json"` | خريطة بالشكل `{ "file.test.js": "Readable name" }` للعرض المباشر للاختبارات. الملفات غير الموجودة فيها تأخذ اسما مولدا من اسم الملف |
| `gate.timeoutSeconds` | رقم، `0` = بلا حد | `3600` | `1800` | أمر الاختبارات الذي يطول أكثر من ذلك يوقف ويفشل الفحص. ولا يحسب الانتظار الذي يسبقه (الأقفال والحمل) |
| `gate.streamEvents` | `true`, `false` | `true` | `false` | يطبع الفحص `GATE-STEP` / `GATE-FAIL` / `GATE-DONE` أسطر أحداث إلى جانب مخرجاته (منذ 0.2.2). الخيار `--no-stream` يوقفها لتشغيلة واحدة، و`--events-only` يطبعها دائما |
| `gate.killGuard` | `"block"` أو `"warn"` أو `"off"` | `"block"` | `"warn"` | ما يفعله حارس الإيقاف أثناء عمل الفحص |
| `gate.checkoutGuard` | `"block"` أو `"warn"` أو `"off"` | `"block"` | `"warn"` | ما يفعله حارس نسخة العمل مع `git checkout`/`switch`/`reset --hard`/`merge`/`rebase`/`pull` في نسخة عمل يختبرها فحص |

لا يسمح إلا بالمسارين `fast` و`full`.

### `deploy`

| المفتاح | النوع | الافتراضي | مثال | المعنى |
| --- | --- | --- | --- | --- |
| `deploy.backupPattern` | نص فيه `{stamp}` | `""` | `"backups/before-deploy-{stamp}.sql.gz"` | إذا حدد وجب أن يأتي كل سجل نشر مع ختم نسخة احتياطية، ويحفظ السجل النمط بعد ملء الختم فيه. والقيمة التي ليس فيها `{stamp}` خطأ في الإعدادات: لا يعمل شيء حتى تصححها أو تحذف المفتاح |

### `janitor`

| المفتاح | النوع | الافتراضي | مثال | المعنى |
| --- | --- | --- | --- | --- |
| `janitor.enabled` | قيمة منطقية | `true` | `false` | `false` توقف [المنظف](JANITOR.md): لا مراقب، ولا تنظيف قبل الفحص، ولا يغلق `janitor --apply` شيئا. ويبقى التشغيل التجريبي متاحا. نفذ `start` بعد تغييرها. وأي قيمة غير `true` أو `false` خطأ في الإعدادات |
| `janitor.unscopedKinds` | قائمة من `"chrome"` و`"sim"` و`"emulator"` | `[]` | `["chrome"]` | الأنواع التي يجوز للمنظف إغلاقها اعتمادا على سجل الملكية الخاص بالمشروع حتى إذا لم يربطها أصل حي بالمشروع. من دون هذا التفعيل لا يعتد إلا بالأصل الحي لنوع `chrome`، ولا يغلق أي محاك. وأي نوع آخر في القائمة خطأ في الإعدادات |
| `janitor.mainCheckoutGateOnly` | قيمة منطقية | `false` | `true` | `true`: الفحوص وحدها تشغل خادم تطوير في نسخة العمل الرئيسية، فالمتروك هناك يغلق مهما كان عمره. `false`: خادم التطوير في نسخة العمل الرئيسية لا يغلق أبدا، بل يسأل عنه فقط |
| `janitor.fixtureScripts` | قائمة مسارات | `["scripts/qa-fixture-server.js"]` | `["tools/fixture.js"]` | السكربتات التي يعدها المنظف خادم اختبار |
| `janitor.nextLauncherScripts` | قائمة مسارات | `["scripts/start-next.js"]` | `[]` | السكربتات التي تشغل Next.js داخل العملية نفسها |
| `janitor.plumbingScripts` | قائمة مسارات | `["scripts/test-lane.js", "scripts/test-mariadb-isolated.js"]` | `["scripts/run-tests.js"]` | مغلفات تكتفي بتشغيل أشياء أخرى. تتخطى عند البحث عن صاحب العملية |
| `janitor.disposableIgnored` | قائمة أسماء | `[]`، تضاف إلى القائمة المدمجة | `["runtime"]` | ملفات متجاهلة يجوز أن تفقد مع worktree مدمجة. المدمج: `node_modules`، `.next`، `dist`، `build`، `out`، `coverage`، `.turbo`، `.cache`، `.DS_Store`. أي ملف متجاهل آخر يمنع إزالة worktree |

### `scheduler`

قائمة [الجاهز الآن](GUIDE.md#الجاهز-الآن). الرقم الخارج عن مداه، أو الذي ليس رقما، يرجع إلى القيمة الافتراضية. أما قيمة `mode` غير المعروفة فخطأ في الإعدادات. ومفاتيح الإصدارات السابقة (`intervalSeconds` و`loadHard` و`maxGates` و`batchMax` و`timeCapMs` و`impact` و`budget` و`costPerRun` و`areaPaths` و`learning`) تهمل بلا خطأ.

| المفتاح | النوع | الافتراضي | المدى | المعنى |
| --- | --- | --- | --- | --- |
| `scheduler.mode` | `"suggest"`، `"off"` | `"suggest"` | | `off`: بلا قائمة |
| `scheduler.loadStart` | رقم | عدد أنوية الجهاز | 0.5-1000 | الحمل الذي تظهر عنده قائمة «الجاهز الآن» تنبيها. لا يفرغ القائمة، ولا يتبعه تنبيه الحمل المرتفع (10 و20) |
| `scheduler.maxHeavy` | رقم | `3` | 0-16 | العدد المعتاد لمساعدي Opus وFable في وقت واحد، ويعرض في «المتسع». لا يمنع شيئا. أما عدد المساعدين من أي نموذج في وقت واحد فلا يضبط هنا بل [في الصفحة](GUIDE.md#عدد-المساعدين-في-وقت-واحد-والإيقاف-المؤقت) |

### `requests`، `usage`، `pages`

| المفتاح | النوع | الافتراضي | مثال | المعنى |
| --- | --- | --- | --- | --- |
| `requests.staleAfterHours` | رقم أكبر من 0 | `6` | `12` | الضغطة التي تبقى بلا رد هذه المدة تسرد قديمة ولا تعود تحجز بطاقتها: ضغطة جديدة تحل محلها |
| `ownerSteps` | قيمة منطقية أو كائن | `true` | `false` | فحص خطاف Stop لما تتركه الرسالة الختامية للمالك: خطوة أو أمر ينتظره أو عرض دون بطاقة، وعمل مؤجل دون مهمة. `false` أو `{ "enabled": false }` يوقفه |
| `ownerSteps.verbs` | `{ "ar": [...], "en": [...] }` | لا يوجد | `{ "en": ["reboot"] }` | أفعال تُضاف إلى الأفعال المدمجة (الكلمة الأولى من السطر يجب أن تكون منها) |
| `ownerSteps.skipVerbs` | `{ "ar": [...], "en": [...] }` | لا يوجد | `{ "en": ["keep"] }` | أفعال مدمجة لا تُحتسب أبدًا في هذا المشروع |
| `closingCheck` | قيمة منطقية أو كائن | `true` | `false` | اسم آخر للمفتاح `ownerSteps`، ومعه `closingCheck.verbs` و`closingCheck.skipVerbs` نفسهما. ويغلب إذا وجد الاثنان |
| `dispatchReminder` | قيمة منطقية أو كائن | `true` | `false` | تذكير الجلسة الرئيسية حين تعدل ملفات المشروع بنفسها بدل أن تكلف مساعدا، مرة واحدة على الأكثر كل 30 دقيقة في الجلسة. `false` أو `{ "enabled": false }` يوقفه |
| `coordinatorReminders` | قيمة منطقية أو كائن | `true` | `false` | تذكير الجلسة الرئيسية بحالة مهمة لا تطابق من يعمل عليها، وبأمر `git stash` في مستودع فيه أكثر من worktree، وبالأخطاء الجديدة في `logs/hooks.log`. يُقال كل تذكير مرة واحدة ولا يمنع شيئا. `false` أو `{ "enabled": false }` يوقفها كلها |
| `editGuard` | قيمة منطقية أو كائن | `true` | `false` | يرفض أدوات `Edit` و`Write` و`NotebookEdit` حين تستدعيها جلسة المنسق بنفسها، ليذهب العمل إلى مساعد له رقم مهمة TASK. وجلسة المنسق هي الجلسة الرئيسية لمشروع شُغلت لوحة متابعته، في مجلد المشروع نفسه؛ لا worktree مرتبط، ولا قبل التشغيل الأول، ولا مع `AGENTDESK_SESSION_GUARD=0` ([الدليل](GUIDE.md)). ولا يرفض إلا هذه الأدوات الثلاث: لا يمنع Bash ولا أدوات MCP ولا غيرها مما يكتب، فهو تذكير لا حد أمني. ولا يرفض تعديلات المساعدين، ولا مجلد ذاكرة Claude للجلسة (`~/.claude/projects/<project>/memory/`)، ولا ملفات الخطط (`~/.claude/plans/`). `false` أو `{ "enabled": false }` يوقفه، وتبقى أسطر الدور الخمسة التي تُعطى للجلسة |
| `usage.enabled` | قيمة منطقية | `true` | `false` | إحصاء التوكنات لكل نموذج |
| `usage.pricesFile` | مسار | لا يوجد | `"prices.json"` | ملف أسعار محلي بصيغة LiteLLM، لتقدير التكلفة ([USAGE.md](../USAGE.md)، بالإنجليزية) |
| `pricing` | `false` أو كائن | `{}` (الأسعار المعلنة المدمجة) | `{ "claude-opus-5-5": { "input": 4, "output": 20, "cacheWrite": 5, "cacheRead": 0.2 } }` | أسعار تقدير التكلفة بالدولار الأمريكي لكل مليون توكن، لكل معرف نموذج. المدخل يستبدل السعر المدمج لذلك النموذج أو يضيف نموذجا، والأرقام الأربعة مطلوبة كلها. والقيمة `false` توقف التقدير. وله الأولوية على `usage.pricesFile`، وكذلك في المعرفات المؤرخة للنموذج |
| `notifications` | قيمة منطقية | `true` | `false` | القيمة `false` تزيل صف إشعارات سطح المكتب من قائمة الترس |
| `net.enabled` | قيمة منطقية | `true` | `false` | القيمة `false` (أو `"net": false`) توقف قياس الاتصال بالإنترنت، وتبقى أيقونته باهتة في شريحة الرأس. وهو مفعل افتراضيا فيرسل الخادم أمر `ping` واحدا إلى 1.1.1.1 كل 10 ثوان، ولا يخرج من الجهاز شيء غيره |
| `pages.map` | مسار | لا يوجد | `"map.html"` | صفحة إضافية اختيارية من عندك، تقدم على `/map` ([مثال](../../examples/demo/map.html)) |

يوجد مفتاح آخر هو `root`، ولا يقبل إلا في ملف يسميه `AGENTDESK_CONFIG`: يحدد جذر المشروع عندما يكون ملف الإعدادات في مكان آخر (الاختبارات، نسخ إعادة العرض).

## 2. الأوامر

الأمر برنامج نصي داخل الإضافة: `node "<plugin folder>/cli/agentdesk.js" <command> [args]`. وهو ليس على PATH. يعرف Claude المسار الكامل عند بدء الجلسة، ويطبعه `/agentdesk:status`. ويكتبه الجدول بالصيغة `agentdesk <command>`، وهو اسم [دالة الطرفية](GUIDE.md#الخطوة-3-اختياري-الأمر-في-طرفيتك). كل أمر يعمل على المشروع الذي يملك مجلد العمل. وإذا منع sandbox أحد هذه الأوامر طلب من Claude أن يشغله خارجه وأن يذكر الأمر والسبب؛ ويتوقف [من يوافق على ذلك](GUIDE.md#sandbox-الأوامر) على وضع الصلاحيات وقواعدك.

| الأمر | ما يفعله | مثال |
| --- | --- | --- |
| `init [<name>] [<port>] [--name <name>] [--port <port>] [--repo <dir>] [--title "<title>"] [--language ar\|en]` | ينشئ `.claude/monitor.json` في المجلد الحالي. من دون اسم يأخذ اسم المجلد. ومن دون منفذ يأخذ أول منفذ من 6400 لا يستمع عليه برنامج ولا تذكره إعدادات يعرفها (المجلدات المجاورة، واللوحات التي ربطت بها جلسة)؛ ولا يرى لوحة متوقفة في مكان آخر، وعندها يذكر `start` التعارض. والمنفذ الذي تعطيه يجب أن يكون بين 1024 و65535 وأن يكون غير مستعمل: يرفض الأمر منفذا يستمع عليه برنامج، أو منفذا تذكره إعدادات مجلد مجاور (مشروع شقيق لا يعمل الآن)، ويقترح منفذا شاغرا بدلا منه. ويعد سطر `existing work:` ما في المشروع من عمل قائم، وتسجله أول جلسة | `agentdesk init --name my-app --port 6400 --language en` |
| `start` | يشغل الخادم ومراقب المنظف منفصلين عن الطرفية. وإذا كانت `janitor.enabled` هي `false` شغل الخادم وحده وأوقف مراقبا ما زال يعمل. يرفض منفذا يشغله شيء آخر، ويرفض البدء داخل sandbox يمنع `ps`. وإذا كان الخادم يعمل وهو أقدم من الإضافة ذكر رقمي الإصدارين وأمر إعادة التشغيل | `agentdesk start` |
| `stop [--from-worktree]` | يوقف ما شغله `start` لهذا المشروع، ولا شيء غيره. ومن داخل مجلد عمل (git worktree) يرفض ويذكر المشروع والمنفذ والمجلد الذي سيتأثر، و`--from-worktree` ينفذه عن قصد | `agentdesk stop` |
| `restart [--from-worktree]` | `stop` ثم `start`، ثم ينتظر حتى تجيب بيانات الصفحة. ويرفض ما دام فحص للمشروع يعمل، ومن داخل مجلد عمل مثل `stop` | `agentdesk restart` |
| `status` | المشروع، والجذر، والإعدادات، ومجلد الحالة، والرابط، وهل يعمل الخادم والمنظف (`off` إذا كانت `janitor.enabled` هي `false`)، ورقما الإصدارين إذا كان الخادم أقدم من الإضافة، والطلبات المفتوحة والقديمة. رمز الخروج 0 إذا كان خادم هذا المشروع يعمل، و4 إذا لم يكن أي خادم يعمل، و3 إذا كان برنامج آخر يشغل المنفذ (`PORT CONFLICT`) | `agentdesk status` |
| `bind [project folder]`، `unbind` | داخل جلسة Claude Code فقط: يجعل هذه الجلسة وحدها تستخدم لوحة مشروع آخر، أو يعيدها إلى لوحة مجلدها. ويعرض `bind` وحده اللوحة التي تستخدمها. يرفض إذا كان `AGENTDESK_CONFIG` محددا. راجع [الدليل](GUIDE.md#جلسة-واحدة-على-لوحة-مشروع-آخر) | `agentdesk bind ~/work/other-project` |
| `credit-key add [id]\|status\|delete` | لك، في الطرفية عندك: مفتاح Console للعمل على رصيدك في Console. يقرأ `add` المفتاح دون إظهاره ويحفظه في مخزن النظام (سلسلة المفاتيح في macOS أو خدمة الأسرار في Linux)، أو يسمي، حيث لا يوجد مخزن كهذا، المشروع الذي ينتظر مفتاحا والمبلغ الكلي والنماذج، ثم يسلم المفتاح إلى خادمه: وهذه موافقتك، وتبدأ المهام بعدها من تلقاء نفسها (يلزم `id` إن انتظر أكثر من مشروع). ويسأل `delete` في نافذة من النظام. وتخص `add` و`status` و`delete` مشروع المجلد الذي أنت فيه، ويُرفض مفتاح يستخدمه مشروع آخر على هذا الجهاز ويُذكر اسمه. ولا يُكتب المفتاح في سطر الأمر أبدا | `agentdesk credit-key add` |
| `diagnostics` | النص الذي يمكن أن يحمله بلاغ عن مشكلة: الإصدارات، والأخطاء المسجلة، والمجاميع، وسطر لكل مهمة، بأرقام وكلمات ثابتة. وإذا لم يرد الخادم: الإصدارات، وحالة العملية والمنفذ، والأخطاء المسجلة | `agentdesk diagnostics` |
| `survey [--json\|--done]` | ما في المشروع من عمل قائم، قراءة فقط: المهام المفتوحة والحالات التي يخالفها git، والفروع غير المدموجة، ونسخ العمل، والتغييرات غير المحفوظة، وما في stash، والنقاط المفتوحة في ملفات الخطط، والمهام التي تغطي كلا منها. ومن دون git: المهام وملفات الخطط. يضيف `--json` نص الدليل `evidence` لكل نتيجة. ولا يكتب `--done` إلا علامة أن العمل القائم سجل | `agentdesk survey` |
| `serve` | [داخلي](#7-الثبات). يشغل الخادم في الواجهة | `agentdesk serve` |
| `watch` | يطبع ضغطاتك فور وصولها (أسطر `NEW` و`OPEN` و`DONE` و`UNVERIFIED` و`UNCHECKED`)، سطرا واحدا لكل ضغطة: `NEW <id> <type> <target> <choice> "<note>"`، ويضاف ` note: "<typed note>"` إذا اخترت خيارا مع ملاحظة، و`NEW <id> note <decision> "<typed note>"` للملاحظة المرسلة وحدها. النص سلسلة JSON، ففاصل السطر يظهر `\n`. السطر `OPEN` ضغطة كانت معلقة من قبل، و`DONE <id> <type> <target>` تأجيل أو إعداد في الصفحة طبقه الخادم بنفسه (ومع الإعداد معناه بين قوسين)، و`UNVERIFIED` سطر لم يكتبه الخادم، و`UNCHECKED` سطر يتعذر التحقق منه ما دام الخادم متوقفا؛ لا تعمل بموجب الأخيرين. مع `--once`: ينتظر حتى يوجد طلب معلق واحد على الأقل (ومنها المعلقة عند البدء) أو يتغير إعداد، ثم يطبع الدفعة وينتهي بالرمز 0؛ شغله بأمر Bash مع `run_in_background` ومن جديد بعد كل دفعة. ومن دون `--once` يبث ولا ينتهي من تلقاء نفسه | `agentdesk watch --once` |
| `feed "<text>" [--kind info\|done\|warn\|need] [--ref <id>] [--truncate]`، `feed --tail [n]` | ينشر سطر خبر واحدا، 300 حرف على الأكثر؛ الأطول يرفض، أو يقص مع `--truncate`. ويطبع `--tail` أحدث الأخبار (10) ولا ينشر شيئا. النص الوارد بعد `--` منفردة يعد نصا مهما كان شكله | `agentdesk feed "TASK-12 merged" --kind done --ref TASK-12` |
| `card decision '<json>'` | ينشئ بطاقة قرار (يحتاج إلى الأمر `backlog`). يطبع الرقم الجديد. الحقل `task` (‏`TASK-n`، أو عدة أرقام بينها فواصل، أو `none`) يحدد المهام التي يسأل عنها القرار، وبدونه تحسب كل مهمة يذكرها العنوان. يرفض كل أمر `card` الحقل الذي لا يعرفه ويذكر حقوله | `agentdesk card decision '{"title":"Which chart library?","summary":"Two charts are needed.","options":[{"label":"Small SVG helper","effect":"No dependency"},{"label":"Full library","effect":"Adds 60 KB"}],"recommend":"Small SVG helper"}'` |
| `card details '<json>'` | يكتب شرح قرار أو مهمة أو مسودة موجودة. المسودة `DRAFT-n` تحتاج كذلك إلى قيمة `title` المطابقة تماما؛ والقرار يقبل `task` كما في `card decision`، ويحتفظ بقيمته إذا لم تذكر | `agentdesk card details '{"id":"TASK-12","summary":"…","options":[],"recommend":"…"}'` |
| `card suggestion-start '<json>'` | يحول مسودة مقترح إلى مهمة ويطبع رقم المهمة الجديد | `agentdesk card suggestion-start '{"id":"DRAFT-3"}'` |
| `card action-open '<json>'` | يفتح بطاقة خطوة، أو سؤالا مع `"question": true`. الحقول: `id`، `title`، `detail`، `command`، `risk`، `question`، `delegatable`، `task` (رقم `TASK-n` الذي تعطله الخطوة). ورقم بطاقة مغلقة يفتحها من جديد كأنها جديدة، دون «تأجيلك» السابق | `agentdesk card action-open '{"id":"renew-key","title":"Renew the staging API key","detail":"…","risk":"Staging stops on Friday","delegatable":false}'` |
| `card action-done '<json>'` | يغلق بطاقة خطوة | `agentdesk card action-done '{"id":"renew-key"}'` |
| `card request-close '<json>'` | يرد على ضغطة: `picked`، ثم `done` أو `rejected`، مع رسالة قصيرة (حتى 300 حرف). والملاحظة المرسلة وحدها تحتاج إلى `message` عند إغلاقها: هي الرد الذي تعرضه بطاقتها، حتى 2000 حرف، وإغلاقها مرة أخرى برسالة أخرى يصحح الرد. الحقول: `id`، `status`، `message`، `by` (من يرد) | `agentdesk card request-close '{"id":"9c1d…","status":"done","message":"Started TASK-12"}'` |
| `gate <TASK-n\|MAIN> [checkout] [--no-stream\|--events-only]` | يشغل الفحص ويسجله. رمز الخروج 0 عند النجاح. يطبع أسطر `GATE-STEP <step>` و`GATE-FAIL <lane> <file>:<line> "<test name>"` و`GATE-DONE passed\|failed <seconds>` (منذ 0.2.2؛ قيمة `<step>` هي `started <lane> lane` أو `cached` أو `waiting-for-lock` أو `waiting-for-browser-lock` أو `waiting-for-load` أو `lint-passed` (بعد سطر `Biome lint … passed`) أو `summary`، والاختبار المجهول مكانه يظهر `unknown:0`). الخيار `--events-only` يطبع هذه فقط على stdout والباقي على stderr لأداة Monitor، و`--no-stream` لا يطبع منها شيئا | `agentdesk gate TASK-12 worktrees/TASK-12` |
| `deploy <release> <commit> [backupStamp]` | يسجل نشرا مكتملا | `agentdesk deploy 2026-11-19-main abc1234` |
| `janitor [--apply\|--watch] [--from-worktree]` | تشغيل تجريبي افتراضيا. `--apply` يغلق المتروك. `--watch` يكرر كل 5 دقائق. وإذا كانت `janitor.enabled` هي `false` فلا يعمل إلا التشغيل التجريبي. ويرفض `--apply` و`--watch` من داخل مجلد عمل مثل `stop` | `agentdesk janitor --apply` |
| `janitor --claim <pid\|udid> [--note "who"]`، `janitor --unclaim <pid\|udid>` | يسجل أن هذا المشروع بدأ عملية أو محاكيا، أو يلغي ذلك. ويقصر `--kinds=<list>` التشغيلة على بعض [الأنواع](JANITOR.md) | `agentdesk janitor --claim 43122 --note "TASK-12 browser test"` |
| `agent <id> <role> <status> [task] ["note"] [--model m]` | يضبط صف مساعد يدويا. الأدوار: `planner`، `executor`، `reviewer`، `researcher`. الحالات: `working`، `done`، `failed`، `stopped` | `agentdesk agent exec-task-12-a1b2c3 executor stopped TASK-12 "cancelled"` |
| `agent <id>\|--row <rowKey>\|--task TASK-n\|--agent <agentId>\|--match "<words>" [--progress <0-100>] [--step "<now doing>"] [--expect <1-360>] [--waiting-on TASK-n\|none] [--add-task TASK-n] [--verdict pass\|changes]` | يحدث صفا موجودا، مع خيار واحد على الأقل. ويضيف `--add-task` مهمة أخرى إلى صف مساعد يعمل. يأخذ `--row` مفتاح الصف الذي أعطاه الملحق للمساعد (`AgentDesk row key: r-…`، في آخر تعليماته، أو عند بدئه في الوضع التلقائي auto)، والحكم له على `--task` / `--agent` / `--match` إذا جاءت معه. أما مع `--verdict` فالمفتاح الذي لا يحمله أي صف يُرفض ولا يُرجع إلى تلك الخيارات: لا يُكتب شيء، ورمز الخروج 1. يجد `--task` المساعد العامل في المهمة، وإذا عمل فيها عدة مساعدين فالذي هي مهمته الأولى قبل من هي عنده مهمة إضافية، وإذا لم يبق بذلك صف واحد بعينه فلا يُكتب شيء، ورمز الخروج 2، وتُسرد الصفوف بمفاتيح `--row` وأوصافها؛ ومع `--waiting-on` وحده يأخذ أحدث صف للمهمة. ومع `--verdict` وحده يأخذ مراجعة الجولة الأخيرة: أحدث صف مراجع ومعه كل مراجع كان ما يزال يعمل حين بدأ، ومن هؤلاء من ليس له حكم بعد (المراجعة التي انتهت قبل ذلك من جولة سابقة)، وإذا لم يبق بذلك صف واحد بعينه فلا يُكتب شيء، ورمز الخروج 2، وتُسرد الصفوف. ويجد `--match` صف العمل الوحيد الذي تحتوي ملاحظته الكلمات. و`--progress` و`--step` يحلان محل تقدير الصفحة (المعلم بالرمز ≈)، و`--expect` يحدد الدقائق المتوقعة للتشغيل، و`--waiting-on` يذكر المهمة التي تنتظرها هذه، و`--verdict` يسجل حكم مراجع (على صفوف المراجعين فقط) | `agentdesk agent --task TASK-12 --progress 40 --step "writing the tests"` |
| `wait <TASK-n> --on task:TASK-n\|release\|checks\|review\|time:<ISO>\|other --why "<text>"`، `wait <TASK-n> --clear` | يسجل سبب انتظار مهمة، ولكل مهمة انتظار واحد، والسبب لا يزيد على 200 حرف. ويجب أن يذكر الوقت مع منطقته الزمنية. وينتهي الانتظار من تلقاء نفسه: إذا بدأ مساعد العمل في المهمة، أو تغيرت حالتها أو صارت Done، أو صارت المهمة المنتظرة Done، أو ظهر وسم `v*` جديد على الفرع الرئيسي (`release`)، أو حان الوقت المحدد (`time`). وينهيه `--clear` يدويا | `agentdesk wait TASK-9 --on task:TASK-8 --why "needs its new table"` |
| `ready-stats [--days 14] [--json]` | [داخلي](#7-الثبات). مدى مطابقة «الجاهز الآن» لما بدأ فعلا: ما بدأ وهو من الثلاثة الأولى، والأسطر الخاطئة، وما بدأ بعد أن قرأها المنسق | `agentdesk ready-stats` |
| `usage [--json\|--no-scan\|--scan\|--reset]` | التوكنات لكل نموذج، ومعها تكلفة تقديرية بأسعار API المعلنة. `--reset` يمحو الأعداد ويبدأ الإحصاء من الآن. ولم يعد `--scan` يفعل شيئا، ويقول ذلك: يبلغ Claude Code بالأعداد أثناء عمله. ولا يغير `--no-scan` شيئا | `agentdesk usage --json` |
| `state-set <file> <key> '<json>'` | [داخلي](#7-الثبات). تعديل محمي بقفل لملف حالة (`agents`، `details`، `user-actions`، `deploy`، `checks`، `gate-cache`). وكذلك `--patch <key.field> '<json>'` و`--delete <key>`. ملاذ أخير: الملفات التي يعدلها [داخلية](#7-الثبات) | `agentdesk state-set user-actions --patch renew-key.title '"Renew the key today"'` |
| `help` | يسرد الأوامر | `agentdesk help` |
| `--version` | يطبع رقم إصدار الإضافة | `agentdesk --version` |

### رموز الخروج

للرقم معنى واحد في كل الأوامر.

| الأمر | `0` تم | `1` فشل | `2` استعمال خاطئ أو لا إعدادات | `3` المنفذ مشغول | `4` لا يعمل |
| --- | --- | --- | --- | --- | --- |
| `help`، `--version` | طبع | | | | |
| `init` | أنشئ الملف | رفض: المنفذ مشغول، أو المشروع قائم من قبل | خيار أو كلمة خاطئة | | |
| `start`، `restart` | الخادم يعمل، حتى لو تعذر تشغيل مراقب المنظف (ويذكر ذلك سطر `warning:`) | لم يبدأ: sandbox للأوامر، أو أن خادم هذا المشروع قد يكون عاملا لكنه لا يجيب على المنفذ المكتوب في الإعدادات؛ و`restart` كذلك أثناء فحص أو من داخل مجلد عمل | لا إعدادات | برنامج آخر يشغل المنفذ | |
| `stop` | لوحة متابعة هذا المشروع لم تعد تعمل | تعذر إيقاف شيء، أو شغل من داخل مجلد عمل | لا إعدادات | برنامج آخر يشغل المنفذ: لم يوقف منه شيء | |
| `status` | خادم هذا المشروع يعمل | | لا إعدادات | برنامج آخر يشغل المنفذ (`PORT CONFLICT`) | خادم هذا المشروع لا يعمل |
| `diagnostics` | طبع | | لا إعدادات | | |
| `bind` | ربط، أو عرض الربط | رفض: لم تشغله جلسة Claude Code، أو `AGENTDESK_CONFIG` محدد | معاملات خاطئة، أو المجلد المذكور لا إعدادات له | | |
| `unbind` | ألغي الربط، أو لم يكن ربط | لم تشغله جلسة Claude Code | معاملات خاطئة | | |
| `credit-key` | حُفظ المفتاح أو سُلّم أو حُذف، أو طبعت حالته | أُلغي، أو لم يُحفظ، أو لا شيء ينتظر مفتاحا، أو ينتظره أكثر من مشروع | معاملات خاطئة، أو ليست طرفية | | |
| `serve` | أوقفته `SIGTERM` أو `SIGINT` | أوقفه خطأ | لا إعدادات | برنامج آخر يشغل المنفذ | |
| `gate` | نجح | فشل، أو لم يشغل | معاملات خاطئة، أو حد زمني أو مدة انتظار قفل ليست عددا من الثواني، أو لا إعدادات | | |
| `watch`، `survey`، `feed`، `card`، `agent`، `wait`، `deploy`، `state-set`، `usage`، `janitor`، `ready-stats` | تم (`watch --once`: طبعت دفعة) | تعذر الإجراء أو رفض | معاملات خاطئة، أو لا إعدادات | | |

معنى «لا إعدادات» أن المجلد ليس له `.claude/monitor.json`، أو أن الملف لا يصلح للاستعمال، أو أن ربط الجلسة لا يمكن اتباعه. الكلمة التي ليست أمرا تخرج بالرمز 2، وإصدار Node الأقدم من 20 بالرمز 1. ويتجاهل `start` و`stop` و`restart` و`status` و`diagnostics` و`serve` و`watch` و`janitor` الكلمة الزائدة التي لا يقرؤها. والأمر الذي توقفه إشارة (`gate`، و`watch` من دون `--once`، و`janitor --watch`) ينتهي بتلك الإشارة.

أربعة سكربتات مساعدة في المستودع، ليست جزءا من الإضافة:

| السكربت | ما يفعله |
| --- | --- |
| `node scripts/make-demo.js <new folder> [--port n] [--language en\|ar]` | يبني مشروعا مصطنعا لمشاهدة الصفحة به |
| `scripts/export-clean.sh [target] [ref]` | ينسخ الملفات المتتبعة إلى مجلد جديد فيه commit واحد ومؤلف محايد، ويتحقق من خلو النسخة مما لا يجوز نشره |
| `node scripts/release-notes.js <version>` | يطبع قسم إصدار واحد من CHANGELOG، ليكون ملاحظات إصداره على GitHub |
| `node scripts/test.js [options]` (`npm test`) | يشغل ملفات الاختبار بالأمر `node --test`، ويترك على Windows الملفات المذكورة في `test/windows-skips.json` |

## 3. أوامر slash والمهارة

| الاسم | ما يفعله |
| --- | --- |
| `/agentdesk:init [name] [port]` | ينفذ `agentdesk init`، ويعرض الملف وما يحتاج إلى تعديل وما في المشروع من عمل قائم |
| `/agentdesk:start` | يشغل لوحة المتابعة ويجهز مراقب الأزرار، ومنذ ذلك تنسق الجلسة العمل وفق المهارة أدناه. وفي المرة الأولى في مشروع فيه عمل قائم يسجل ذلك العمل أيضا |
| `/agentdesk:status` | يعرض نتيجة `agentdesk status` |
| `/agentdesk:stop` | يوقف لوحة المتابعة ومهمة المراقب |
| المهارة `agentdesk:coordinator` | إجراء المنسق: بدء الجلسة، وتسجيل العمل القائم، والمساعدون، ومسار العمل، وأسطر الأخبار، والبطاقات، وإغلاق الطلبات، والمنظف بعد كل تسليم. قواعد المشروع في `CLAUDE.md` مقدمة عليه |

لا يسمح مسبقا إلا بأمرين: `status` في `/agentdesk:status`، و`watch --once` في `/agentdesk:start`. وفي غيرهما يسألك Claude Code أو يقرر بحسب وضع الصلاحيات ([sandbox الأوامر](GUIDE.md#sandbox-الأوامر)).

## 4. أدوات MCP

خادم MCP الخاص بالإضافة اسمه `monitor`، فالاسم الكامل للأداة هو `mcp__plugin_agentdesk_monitor__<tool>`. كل أداة تعمل على مشروع الجلسة، وتعيد خطأ في مشروع بلا إعدادات.

| الأداة | المعطيات (الإلزامية بخط عريض) | ما تفعله |
| --- | --- | --- |
| `monitor_status` | لا يوجد | المشروع، والرابط، والجذر، ومجلد الحالة، وأرقام المساعدين العاملين، و`openRequests` و`staleRequests`، و`next`: قائمة «الجاهز الآن» مختصرة (الجاهز، وما ينتظر وماذا ينتظر، وما لم يتحرك منذ أكثر من 6 ساعات، والمتسع). وفي `room` يذكر `agents` عدد المساعدين العاملين من العدد الذي تسمح به في وقت واحد، ويظهر `paused: true` أثناء [الإيقاف المؤقت](GUIDE.md#عدد-المساعدين-في-وقت-واحد-والإيقاف-المؤقت): ينتظر ما لم يبدأ من المهام، ويستمر ما بدأ. ويظهر `planLimit` بعد أن يبلغ العمل في هذا المشروع أحد حدود اشتراك Claude ([كيف يعرف](GUIDE.md#9-hooks-ما-الذي-يعمل-ومتى)): `now` الحدود التي ما زالت مبلوغة (`kind`: `5-hour` أو `weekly` أو `opus` أو `sonnet`، و`wholePlan`، و`reachedAt`، و`resetsAt` وقيمته `null` إذا لم يقرأ الوقت)، و`last` آخر ما انتهى منها (ومعه `overAt` و`overBy`: `turn` أو `resumed` أو `time` أو `age`)، و`unrecognised` شكل الرسائل التي لم تمكن قراءتها. ولا يرى إلا جلسات هذا المشروع |
| `monitor_feed` | **`text`**، `kind` (`info`، `done`، `warn`، `need`)، `ref`، `truncate` | تنشر سطر خبر واحدا |
| `monitor_agents` | لا يوجد | أحدث 40 صفا للمساعدين، والعاملون أولا |
| `monitor_agent` | `id` أو `agentId`؛ مع **`role`** و**`status`**، أو `addTask` (`TASK-n`) وحده؛ `task`، `note`، `model`، `expectedMinutes` (1-360)، `waitingOn` (`TASK-n` أو `none`) | تصحح صف مساعد أو تكمله: ما لا تستطيع hooks معرفته (فشل، توقف، المهمة التي تنتظرها الآن). `addTask`: مهمة أخرى أعطيت لمساعد يعمل، فتعد المهمتان قيد العمل |
| `monitor_progress` | `progress` (0-100) أو `expectedMinutes` (1-360) أو `waitingOn` (`TASK-n` أو `none`)، واحد منها أو أكثر، و`row` أو واحد من `id` / `agentId` / `task` / `match`، و`step` | تقدم المساعد كما يبلغ به هو وما يفعله الآن؛ تعرضه الصفحة بدل تقديرها. و`row` مفتاح الصف في آخر تعليمات المساعد، أو الذي وصله عند بدئه في الوضع التلقائي auto، والحكم له على `task` و`match`، ولا يُرجع إليهما إلا إذا لم يحمله أي صف. و`expectedMinutes` المدة المتوقعة للتشغيل يحددها المنسق. و`waitingOn` المهمة التي تنتظرها هذه المهمة بعد اكتمال عملها (تقبل على صف منته أيضا). و`task`: المساعد العامل في المهمة كما يجده `agent --task`؛ وإذا انطبقت على عدة صفوف عاد خطأ يسردها ولم يُكتب شيء |
| `monitor_task_wait` | **`task`**، ومعه `on` (`task:TASK-n`، `release`، `checks`، `review`، `time:<ISO>`، `other`) و`why`، أو `clear` وحده | تسجل سبب انتظار مهمة أو تنهي الانتظار، مثل الأمر `wait` |
| `monitor_review_verdict` | **`verdict`** (`pass`، `changes`)، وواحد من `row` / `id` / `agentId` / `task` / `match` | تسجل حكم المراجع على صفه، والقيمة `changes` تعيد المهمة إلى الإصلاح. و`task` يعمل مثل `--task` مع `--verdict` أعلاه: إذا احتمل الحكم أكثر من مراجع تذكر رسالة الخطأ صفوفهم ومفاتيحها. وقيمة `row` التي لا يحملها أي صف تُرفض |
| `monitor_decision_create` | **`title`**، **`summary`**، `options` (`[{label, effect}]`)، `combinable`، `recommend`، `task` | تنشئ بطاقة قرار. القيمة `combinable: true` فقط عندما يمكنك أخذ الاختيارات كلها معا، فيظهر في البطاقة زر «الكل». والافتراضي ألا يظهر. والحقل `task`: المهام التي يسأل عنها القرار، أو `none` |
| `monitor_card_details` | **`id`**، **`summary`**، `options`، `combinable`، `recommend`، `title` (للمسودة `DRAFT-n`)، `task` (للقرار) | تكتب شرح قرار أو مهمة أو مسودة |
| `monitor_suggestion_start` | **`id`** (`DRAFT-n`)، `title` | تحول مقترحا إلى مهمة وتعيد `TASK-n` |
| `monitor_user_action_open` | **`id`**، **`title`**، `detail`، `command`، `risk`، `question`، `delegatable`، `task` | تفتح بطاقة خطوة أو سؤالا، وتذكر متى لن تعرضها الصفحة كمنتظرة (مؤجلة، أو نقرة سابقة ما زالت تجيبها) |
| `monitor_user_action_done` | **`id`** | تغلق بطاقة خطوة |
| `monitor_request_close` | **`id`**، **`status`** (`picked`، `done`، `rejected`)، `message` | ترد على إحدى ضغطاتك. وللملاحظة تكون `message` الرد الذي تعرضه بطاقتها: إلزامية، وحتى 2000 حرف |
| `monitor_record_deploy` | **`release`**، **`commit`**، `backupStamp` | تسجل نشرا مكتملا |
| `monitor_usage` | لا يوجد | التوكنات لكل نموذج بصيغة JSON، ومعها التكلفة التقديرية (`costUsd`) لكل نموذج وللمجموع، وتاريخ مراجعة الأسعار، وملاحظة بأنها ليست فاتورة. ويظهر `note` إذا كان Claude Code أقدم من أن يحصي (وفيه الإصدار المطلوب)، أو ضاعت أعداد مع تلف `usage.json`، أو تعذرت قراءة ملف الأسعار |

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

ليستدعيها المنسق من دون طلب إذن في كل مرة، اسمح بها في إعدادات المشروع. ويطبع `init` هذه القاعدة مع قاعدة `watch --once` ([الدليل، الخطوة 4](GUIDE.md#الخطوة-4-إنشاء-لوحة-متابعة-للمشروع)):

```json
{ "permissions": { "allow": ["mcp__plugin_agentdesk_monitor__*"] } }
```

## 5. متغيرات البيئة

الاسم القديم ما زال يعمل. وإذا حدد الاثنان غلب الجديد. والاسم الجديد الفارغ يعد غير محدد، فيُقرأ القديم.

| المتغير | من يستخدمه | المعنى |
| --- | --- | --- |
| `AGENTDESK_CONFIG` (القديم: `MONITOR_CONFIG`) | الأوامر | يسمي ملف الإعدادات صراحة بدل البحث من مجلد العمل. ملف كهذا وحده يجوز له أن يحدد `root` أو أن يجعل مجلداته خارج المشروع. تتجاهله hooks |
| `AGENTDESK_HOOKS_USE_MONITOR_CONFIG=1` | hooks | يجعل hooks تلتزم بالمتغير `AGENTDESK_CONFIG` أيضا (الاختبارات). |
| `CLAUDE_PROJECT_DIR` | hooks، خادم MCP، الأوامر | يحدده Claude Code. تعثر hooks والأدوات على المشروع منه، ما لم تكن الجلسة مربوطة بلوحة أخرى |
| `CLAUDE_CODE_SESSION_ID`، `CLAUDE_PID` | hooks، خادم MCP، الأوامر | يحددهما Claude Code. يعرف منهما أي جلسة هذه، من أجل `bind` |
| `AGENTDESK_HOME` | hooks، خادم MCP، الأوامر، الخادم | مكان حفظ الربط وإعدادات الصفحة، إذا لم يكن `~/.agentdesk`. مسار كامل خارج المشروع والمستودع المحيط به، ويهمل ما سوى ذلك |
| `AGENTDESK_NO_SYSTEM_KEY=1` | الخادم، `credit-key` | للاختبارات. لا يستخدم مخزن المفاتيح في النظام ولا نوافذه: يُكتب مفتاح Console في الطرفية عند تفعيل هذا العمل أو رفع حده، ولا تسأل أي نافذة، ولا يُبحث عن `claude` في PATH صدفة الدخول. يُتجاهل عندما يذكره `.claude/settings.json` أو `.claude/settings.local.json` في المشروع نفسه |
| `AGENTDESK_SESSION_GUARD=0` | hooks | يوقف تذكيرات حارس الجلسة: النقرات المعلقة، ومراقب الأزرار، والأسئلة والخطوات بلا بطاقة، وسطر الصحة الذي يذكر الأخطاء الجديدة في `logs/hooks.log`، والتذكير بحالة المهام وبأمر `git stash`، والتذكير بعد تعديل الجلسة الرئيسية ملفا، والتنبيه إلى توقف العمل على رصيد Console، وعند الرسالة إلى أن الإضافة أقدم. وتبقى صفوف المهام الخلفية تسجل |
| `AGENTDESK_TRANSCRIPTS_DIR` (القديم: `MONITOR_TRANSCRIPTS_DIR`) | الاستهلاك | لم يعد له أثر: لا يقرأ أي سجل جلسة. ويذكر `usage` ذلك إذا كان مضبوطا |
| `AGENTDESK_GATE_LANE=fast\|full` (القديم: `VERIFY_LANE`) | الفحص | يفرض مسارا |
| `AGENTDESK_GATE_NO_CACHE=1` (القديم: `VERIFY_NO_CACHE`) | الفحص | يشغل الفحص حتى إذا سبق أن نجحت الشجرة |
| `AGENTDESK_GATE_TIMEOUT_S` (القديم: `VERIFY_TIMEOUT_S`) | الفحص | يتجاوز قيمة `gate.timeoutSeconds` (`0` = بلا حد) |
| `AGENTDESK_GATE_LOCK_WAIT_S` (القديم: `VERIFY_LOCK_WAIT_S`) | الفحص | مدة انتظار فحص آخر (الافتراضي 900، و`0` يرفض فورا) |
| `AGENTDESK_GATE_BROWSER_WAIT_S` (القديم: `VERIFY_BROWSER_WAIT_S`) | الفحص | أقصى مدة لانتظار مسار الفحص الكامل أو قفل المتصفح، تُحسب من بداية ذلك الانتظار (الافتراضي 2700، و`0` يرفض فورا). فحص `MAIN` ينتظر انخفاض الحمل أولا ثم يأخذ المسار الكامل |
| `AGENTDESK_GATE_NO_PREFLIGHT=1` (القديم: `VERIFY_NO_PREFLIGHT`) | الفحص | يتخطى جولة المنظف قبل الفحص، ولا يسجل الفحص للمنظف ما شغله من متصفحات بلا واجهة ومحاكيات |
| `AGENTDESK_GATE_LOAD_MAX` (القديم: `VERIFY_LOAD_MAX`) | الفحص | فحص `MAIN` ينتظر ما دام متوسط الحمل لآخر دقيقة فوق هذه القيمة (الافتراضي 10، و`0` لا ينتظر أبدا). كل قيمة لهذا المتغير أو للمتغيرين التاليين ليست رقما من 0 فأكثر يرفضها كل فحص (رمز الخروج 2) |
| `AGENTDESK_GATE_LOAD_WAIT_S` (القديم: `VERIFY_LOAD_WAIT_S`) | الفحص | أطول مدة لهذا الانتظار، ثم يعمل على أي حال (الافتراضي 600) |
| `AGENTDESK_GATE_LOAD_POLL_S` (القديم: `VERIFY_LOAD_POLL_S`) | الفحص | كل كم ثانية ينظر إلى الحمل أثناء الانتظار (الافتراضي 30) |
| `AGENTDESK_GATE_NO_CAFFEINATE=1` (القديم: `VERIFY_NO_CAFFEINATE`) | الفحص | لا يمنع سكون الجهاز أثناء الفحص: لا يشغل `caffeinate -i -s -w <gate pid>` على macOS ولا `systemd-inhibit` على Linux |
| `AGENTDESK_GATE_BACKGROUND_QOS=1` (القديم: `VERIFY_BACKGROUND_QOS`) | الفحص | اختياري. مع القيمة `1` أو `true` أو `on` أو `yes` (بأي حالة أحرف) تعمل أوامر اختبار الفحص بأولوية خلفية (على macOS `taskpolicy -b` وفي غيره `nice -n 10`، وترثها العمليات الفرعية وكروم وNext) ليبقى الجهاز صالحًا للاستخدام أثناء الفحص. عند عدم ضبطه أو مع أي قيمة أخرى تعمل بالأولوية العادية. هو مطفأ افتراضيًا لأن أثره على الاختبارات ذات المهل الضيقة لم يُقَس بعد؛ سطر `priority:` في سجل الفحص يبيّن الوضع |

داخلية ولا وعد بثباتها: `MONITOR_STATE_DIR` (يقرأ الخادم مجلد حالة آخر لنسخة إعادة عرض على منفذ اختبار، فلا تؤرشف شيئا ولا تبدأ إحصاء التوكنات)، و`MONITOR_INDEX` (يقدم الخادم ملف صفحة آخر من مجلد لوحة المتابعة)، و`MONITOR_REPLAY` (نص JSON يعلم أن هذه نسخة إعادة عرض: لا تكتب ملف الرمز، وترفض إعدادات الصفحة والعمل على رصيد Console، ولا تكتب شيئا في قائمة المهام (backlog)؛ أما الضغطات الأخرى، كالقرار أو الملاحظة، فتقبلها وتسجلها في مجلد الحالة الذي تقرؤه؛ ويمكن أن يحل `files` فيه محل ملفات الاختبار العاملة وأن يضيف `gates` فحوصا تعرض على أنها جارية)، و`MONITOR_NET_FAKE` (نص JSON يثبت حالة الاتصال بالإنترنت التي تعرضها الصفحة؛ لا يقرأ إلا إذا ضبط `MONITOR_STATE_DIR`)، و`MONITOR_COPIES_TTL_MS` (للاختبارات: أقل مدة بالمللي ثانية يحتفظ فيها بما قرئ من نسخ العمل الأخرى قبل قراءته من جديد، والافتراضي 15000)، و`AGENTDESK_STALL_MIN` (عدد الدقائق التي يبقى فيها مساعد يعمل بلا نشاط قبل أن يعرضه الخادم صامتا، والافتراضي 30).

## 6. نقاط HTTP المحلية

تستخدمها الصفحة. يستمع الخادم على `127.0.0.1:<port>` فقط (الحلقة المحلية IPv4، وكل عنوان يطبعه يستخدم `127.0.0.1` لأن `localhost` قد يشير أولا إلى `::1`)، ويرفض كل `Host` ليس `127.0.0.1:<port>` أو `localhost:<port>`. ليست API عاما: فهي [داخلية](#7-الثبات) وقد تتغير في أي إصدار.

| النقطة | الطريقة | الرد |
| --- | --- | --- |
| `/` | GET، HEAD | الصفحة. تضع رمز الضغطات في ملف تعريف الارتباط `agentdesk_token_<port>` (`HttpOnly` و`SameSite=Strict` و`Path=/`). الرمز جديد عند كل تشغيل للخادم ولا يرسل أبدا في رد JSON أو في ترويسة. وتقرؤه الأدوات المحلية العاملة باسم المالك من الملف `<stateDir>/action-token` (بالصلاحيات `0600`، ويعاد كتابته عند كل تشغيل). وبعد إعادة التشغيل تطلب الصفحة المفتوحة `HEAD /` مرة واحدة ثم ترسل الضغطة من جديد |
| `/api/whoami` | GET | `{ project, root, port, pid, pidSpace, version }`: أي مشروع يرد على هذا المنفذ؛ ويبين `pidSpace` أين يصح الرقم `pid` (لكل حاوية أو sandbox أخرى أرقامها). وما دامت سكربتات الصفحة لا تترجم يضاف `pageError` و`pageErrorSince`؛ وما دام بناء الحالة متعذرا يضاف `buildError` و`failingSince` و`hint` (فارغ ما لم يكن الخطأ رفض صلاحية) |
| `/api/state` | GET | كل ما تعرضه الصفحة: المهام، والقرارات، وبطاقات الخطوات، والمقترحات، والمساعدون، والأخبار، والطلبات، ومسار العمل، والنشر، والجهاز، والاستهلاك، وفي `work` إعدادات بدء العمل مع عدد المساعدين العاملين. `?since=<rev>` يرد بالقيمة `{ unchanged: true }` عندما لا يتغير شيء. كل قرار وبطاقة خطوة ومقترح يحمل `fp`، وهي بصمة من 16 رمزا ست عشريا (بادئة sha256) لعنوانه وملخصه وخياراته (العناوين والآثار) |
| `/api/schedule` | GET | «الجاهز الآن». أزيل `/api/schedule/compare` و`/api/schedule/learned`، والرد عليهما 410 |
| `/api/schedule/next` | GET | القائمة نفسها مختصرة بالإنجليزية للمنسق (`monitor_status`)، وتسجل القراءة |
| `/api/gates` | GET | الفحوص الجارية والأخيرة مع اختباراتها. القيمة `?limit=<n>` تحدد عدد الفحوص الأخيرة (من 1 إلى 60) |
| `/api/feed?before=<at>&id=<id>&limit=<n>` | GET | الأخبار الأقدم من الخبر المذكور (ولا يزال `skip=<n>` يعمل) |
| `/api/item/<id>` | GET | تفاصيل مهمة أو قرار أو خطوة أو مقترح |
| `/api/diagnostics` | GET | `{ text }`: بيانات التشخيص لبلاغ عن مشكلة (يبين [SECURITY.md](../../SECURITY.md) ما تحويه) |
| `/api/credit` | GET | العمل على رصيد Console: هل هو مفعّل وهل يبدأ المهام الآن، ولماذا توقف، والحد وتقديرنا لما أُنفق في المجموع (`spentUsd` منذ `since`)، وهو ما يحسب من الحد، وما أُنفق هذا الشهر (`monthUsd` للعرض فقط)، وعدد المهام التي يكفيها الباقي تقريبا (`tasksLeft`، وقيمته null حتى تعرف ثلاث تكاليف)، وكم مهمة تنتظر حدا أكبر (`tooDear`)، ومن أين يبدأ العمل وعلى أي جهة بدأت آخر 10 مهام، وهل لهذا المشروع مفتاح محفوظ ومنذ متى، والمهام التي عملت (`runs`) وما صار إليه عمل كل منها (`review`) ورأي النموذج المراجع (`verdict` و`findings`)، وعند الخطأ رمز HTTP (`status`) وسببه باختصار (`reason`). ويقول `service` إن الخدمة لا تجيب (`kind` وقيمته `network` أو `overloaded`) ومتى المحاولة التالية (`until`)، وللمهمة التي تنتظر `waits`: قيمة `kind` فيه إحدى هاتين ومعها `until`، أو `owner` (وسم يوقف المهمة) أو `turn` (لا مكان لها بعد) بلا `until`. ولا يرد المفتاح أبدا |
| `/api/credit/<setting\|key\|stop>` | POST | نقراته. تحتاج إلى ملف تعريف ارتباط لا يُعطى إلا للصفحة، ويُرفض رمز الأدوات المحلية. وينتظر التفعيل ورفع الحد وحذف المفتاح موافقتك في نافذة من النظام أيضا. أما من أين يبدأ العمل (`source` و`ofTen`) فيُضبط بلا نافذة، لأنه لا يسمح بإنفاق أكثر. ولا عنوان يبدأ مهمة بعينها. يصفها `plugin/monitor/lib/credit-service.js` |
| `/api/requests/issued?ids=…` | GET | ما سجله الخادم لأرقام الطلبات تلك (تحقق المراقب) |
| `/api/action` | POST | يسجل ضغطة. يحتاج إلى `Origin` الخاص بالصفحة، والترويسة `X-AgentDesk: 1`، والرمز الحالي: ملف تعريف الارتباط الخاص بالصفحة، أو الترويسة `X-Monitor-Token` بمحتوى الملف `action-token`. والرمز الخاطئ أو القديم يرد عليه بالرمز 403 والخطأ `stale token`. الجسم: `type` و`target`، و`choice` و`note` و`comment` حيث تنطبق. والضغطة على بطاقة قرار أو خطوة أو مقترح تحمل أيضا `fp`، وهي البصمة التي تلقتها الصفحة مع البطاقة: يرد الخادم بالرمز 400 والخطأ `card changed` إذا تغير نص البطاقة بعدها، وبالخطأ `reload the page` إذا غابت `fp` (صفحة فتحت قبل هذا التحقق). وفي قرار له اختياران أو أكثر تكون `note` نص الاختيار المأخوذ، وأي نص آخر، كالقائمة التي يرسلها زر «الكل»، يرد عليه بالرمز 400 والخطأ `pick one option` إلا إذا كان القرار `combinable`. `comment` هو ملاحظة المالك المكتوبة على قرار (نص عادي من 1 إلى 2000 حرف بعد حذف المسافات الطرفية)، ويقبل مع `decide` ومع `note`، وهو نوع الملاحظة المرسلة وحدها: لا يحسم شيئا ولا يقفل البطاقة ولا يظهر في `requests` (أحدث ملاحظة لكل قرار مفتوح في `notes`، ومعها رد المنسق في `answer` و`answeredAt` و`stamp` و`isNew` بعد أن يرد؛ والقرار المغلق يبقى فيها ما دام رده جديدا، ولمدة 7 أيام على الأكثر، ومعه `closed`: حالته `status`، و`mine` بما في ضغطة المالك من `choice` و`note` إذا كانت هي التي أغلقته، أو `clicked` إذا أخذ خيارا بعد ملاحظته وكانت الحالة تقول غير ذلك). و`read_answer` يجعل هذا الرد مقروءا: `target` هو القرار و`fp` هي `stamp` الرد، بلا أي حقل آخر. والرد الذي صحح بعد عرضه يرد عليه بالرمز 400 والخطأ `card changed`، ولا يضاف سطر إلى `requests.jsonl`. وإعدادات الصفحة هي `set_parallel` (و`target` فيها `on` أو `off`) و`set_agents` (`2` أو `3` أو `4` أو `5` أو `6` أو `7` أو `8`) و`set_pause` (`on` أو `off`) بلا أي حقل آخر، ويرد على أي قيمة أخرى بالرمز 400 والخطأ `invalid setting`، وعلى ما تعذر حفظه بالرمز 500 والخطأ `setting not saved` مع `hint` |
| `/map`، `/api/map/points`، `/api/map/area` | GET، POST | فقط عندما يحدد `pages.map`. تضع `/map` ملف تعريف الارتباط نفسه الذي تضعه `/`، ويحتاج POST إلى `/api/map/area` إلى `Origin` الخاص بالصفحة و`X-AgentDesk: 1` وذلك الرمز. ولم تعد ردود GET من `/api/map/*` تحمل `X-Monitor-Token` |

## 7. الثبات

تبقى أسماء القائمة الأولى أدناه كما هي، وهذا الوعد سار من الإصدار 1.0.0. أما إصدارات 0.2.x التي سبقته فلم تعد بشيء، ويذكر [MIGRATION.md](../../MIGRATION.md#from-02x-to-100) ما تغير في الانتقال.

ما نعد بثباته:

- مفاتيح [`.claude/monitor.json`](#1-ملف-الإعدادات)، بأنواعها وما تفعله.
- [الأوامر](#2-الأوامر)، ما عدا الموسومة بأنها داخلية، بمعاملاتها وخياراتها، و[أوامر slash](#3-أوامر-slash-والمهارة).
- أسماء [أدوات MCP](#4-أدوات-mcp) وأسماء معاملاتها.
- الأسطر التي يطبعها `watch` (`NEW` و`OPEN` و`DONE` و`UNVERIFIED` و`UNCHECKED`) والتي يطبعها `gate` (`GATE-STEP` و`GATE-FAIL` و`GATE-DONE`): الكلمة الأولى وترتيب الحقول. أما الشرح بين قوسين في آخر السطر فصياغة قد تتغير.
- [رموز الخروج](#رموز-الخروج) الموثقة.
- [متغيرات البيئة](#5-متغيرات-البيئة) التي في الجدول، بالاسم الجديد والقديم. ومتغيرات `CLAUDE_*` تخص Claude Code وتتبعه.
- حالة القرار الذي أجيب عنه من الصفحة، في `backlog/decisions/`: الصيغة `accepted: <option>` (أو `rejected: <option>`)، وبين خيارات الإجابة المجمعة `; `، وفي آخر الطويلة جدا `…`. ومن دون خيار من القائمة تكون `accepted` أو `rejected` وحدها. ومع Backlog.md 2 تكون الكلمة وحدها دائما، والخيار في قسم «Decision» من القرار. وإذا كان في ذلك القسم نص بلا علامات Backlog.md فلا يكتب الخيار فيه.

قد يضيف إصدار جديد مفاتيح أو أوامر أو خيارات أو أدوات أو معاملات أو أنواع أسطر أو أسماء خطوات، فعلى السكربت أن يتخطى ما لا يعرفه.

**حذف** اسم موعود به أو **تغييره** لا يكون إلا في إصدار رئيسي جديد. ومن الإصدار 1.0.0 فصاعدًا: الاسم الذي يتغير يظل يعمل باسمه القديم حتى ذلك الإصدار، ويذكر تحذير الاسم البديل. أما أسماء المتغيرات `MONITOR_*` و`VERIFY_*` التي تغيرت قبل 1.0.0 فتُقرأ بلا تحذير.

**داخلي** وقد يتغير في أي إصدار: الأوامر `serve` و`state-set` و`ready-stats`، والمتغيرات `MONITOR_STATE_DIR` و`MONITOR_INDEX` و`MONITOR_REPLAY` و`MONITOR_NET_FAKE` و`MONITOR_COPIES_TTL_MS` و`AGENTDESK_STALL_MIN`، ومخرجات `--json` للأوامر، وما ترد به أدوات MCP، وملفات مجلد الحالة وصيغها (ومنها ما يعدله `state-set`)، وصياغة رسائل hooks ورسالة بداية الجلسة، و[نقاط HTTP](#6-نقاط-http-المحلية)، وبنية الصفحة، وكل ما يطبعه أمر أو أداة ولم تذكره القائمة أعلاه.

**بياناتك تبقى بعد التحديث**: المهام والقرارات والبطاقات والأخبار الموجودة عندك تظل، حتى لو تغيرت صيغة الملف الذي يحملها.

</div>
