# AgentDesk على Windows: تجربة أولية (beta)

[English](../WINDOWS-BETA.md)

**Windows غير مدعوم، وهذا تجريبي.** هي تجربة لمن يريد أن يساعد. لم يجرب شيء مما هنا على Windows: ما تحتها مأخوذ من قراءة الكود.

## المتوقع أن يعمل، ولم يجرب

- `/agentdesk:init` و`/agentdesk:start` و`/agentdesk:status` و`/agentdesk:stop`.
- الصفحة، بالعربية والإنجليزية.
- ظهور المساعدين في الصفحة وانتهاؤهم.
- المهام وبطاقات القرار، مع تثبيت Backlog.md.

## ما لا يعمل أو لا يعول عليه

على Windows تسأل الأداة النظام عن العمليات والمنافذ (ports) بـ PowerShell و`netstat`. وهي تقرأ فقط: لا توقف العمليات على Windows بعد، ولا تعرف لأي مجلد أو مستخدم تعود العملية. لذلك:

- **المنظف (janitor) لا يعمل**: لا شيء يغلق العمليات المتروكة ولا يزيل الـ worktrees المدمجة.
- **أعمال المساعدين الخلفية لا تغلق تلقائيا.**
- **لا تعتمد على الحراس**: حارس القتل وحارس checkout لا يرفضان شيئا هناك، وحراس الفروع والمهام والملفات المؤقتة وحارس push لم تجرب على Windows، وقد لا تمنع شيئا.
- **بدون Git Bash لا تعمل hooks** ولا تظهر رسالة خطأ.
- **عد tokens قد لا يظهر.**
- **الحمل غير معروف**: Windows لا يعطي متوسط الحمل، وتقول الصفحة ذلك.
- **لا شيء يمنع الجهاز من السكون** أثناء العمل.
- **`bind`** (استعمال صفحة مشروع آخر من الجلسة) متروك في هذه التجربة. لا تستعمله.
- **لا عمل على رصيد Console.**
- **الفحص (gate) لا يبدأ**: فهو يحتاج إلى أن يستطيع إيقاف اختباراته.

## قبل أن تبدأ

- تحتاج إلى **تطبيق Claude لسطح المكتب** وتبويب **Code** فيه. أمر `claude` في الطرفية (terminal) غير مطلوب.
- ثبت [Node.js](https://nodejs.org/en/download) 22 أو أحدث و[Git for Windows](https://git-scm.com/download/win) (فيه Git Bash). ثم أغلق التطبيق تماما وافتحه من جديد.
- استعمل **مشروعا للتجربة**، لا مشروعا يهمك. هذه الأوامر تنشئ واحدا، في PowerShell:

  ```powershell
  mkdir $HOME\agentdesk-try
  cd $HOME\agentdesk-try
  git init
  git -c user.name=trial -c user.email=trial@example.com commit --allow-empty -m start
  ```

## القائمة

نفذ الخطوات بالترتيب. اكتب لكل خطوة: نجحت، أو فشلت، مع النص الذي ظهر. إذا فشلت خطوة فأكمل ما يمكن إكماله.

1. **الإصدارات.** في PowerShell: `winver` و`node --version` و`git --version`. وأضف إصدار تطبيق Claude إن وجدته.
2. **التثبيت من داخل التطبيق.** في تبويب Code ابدأ جلسة محلية على المجلد `agentdesk-try`. **لم يتحقق أن إضافة سوق (marketplace) خارجي من داخل التطبيق تعمل**، فاكتب ما ظهر كما هو. أرسل هاتين الرسالتين، واحدة ثم الأخرى:

   ```text
   /plugin marketplace add m-desouki/AgentDesk
   ```

   ```text
   /plugin install agentdesk@agentdesk
   ```

   إذا لم يقبلهما التطبيق فاضغط **+** بجانب خانة الرسالة ثم **Plugins**، وابحث هناك عن طريقة لإضافة السوق `m-desouki/AgentDesk`. وإذا سئلت أين يكون التثبيت فاختر هذا المشروع وحده (local).

   **فقط إذا كان PowerShell يعرف أمر `claude`** (أي أن `claude --version` يطبع إصدارا) يمكنك التثبيت من مجلد المشروع بدلا من ذلك:

   ```powershell
   claude plugin marketplace add m-desouki/AgentDesk --scope local
   claude plugin install agentdesk@agentdesk --scope local
   ```

   إذا لم تنجح أي من الطريقتين فتوقف هنا وأرسل ما ظهر. هذه نتيجة مفيدة.

3. **الإعداد.** ابدأ جلسة جديدة على المجلد نفسه وأرسل `/agentdesk:init`. المتوقع: يظهر الملف `.claude/monitor.json`.
4. **التشغيل.** أرسل `/agentdesk:start`. المتوقع: رابط للصفحة، وتحذير بأن لوحة المتابعة (monitor) تعمل بدون المنظف لأن الأداة لا توقف العمليات على Windows بعد، وسطر يعدد ما هو متوقف على Windows. سجل رقم المنفذ (port) من الرابط.
5. **الصفحة.** هل تفتح بجانب المحادثة؟ إن لم تفتح فافتح الرابط في المتصفح. هل تظهر؟ هل تتغير اللغة بين العربية والإنجليزية؟
6. **مساعد.** اطلب من Claude: "شغل مساعدا فرعيا يعد ملفات المشروع". هل يظهر المساعد في الصفحة ثم ينتهي؟ هل ظهر خطأ hook في الجلسة؟
7. **الحالة.** أرسل `/agentdesk:status`. انسخ ما ظهر.
8. **الإيقاف.** أرسل `/agentdesk:stop` وانسخ ما ظهر. المتوقع أن يتوقف الخادم (الأداة تطلب منه أن ينهي نفسه). ثم أعد تحميل الصفحة. إذا بقيت تعمل فأوقف الخادم من PowerShell، وضع رقم المنفذ مكان `PORT`:

   ```powershell
   Get-NetTCPConnection -LocalPort PORT -State Listen | ForEach-Object { Get-Process -Id $_.OwningProcess }
   ```

   تأكد أن الاسم `node`، ثم نفذ `Stop-Process -Id` برقم العملية (العمود `Id`).
9. **الإزالة.** في التطبيق اضغط **+** ثم **Plugins** وأزل `agentdesk`. وإن كنت ثبتها بأمر `claude`:‏ `claude plugin uninstall agentdesk@agentdesk --scope local`

## إرسال النتيجة

افتح issue في [مستودع (repository) المشروع](https://github.com/m-desouki/AgentDesk/issues) فيها نتيجة كل خطوة. احذف من النص اسمك ومسارات مجلداتك وأي مفتاح قبل الإرسال.
