package app.shmsw

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.speech.RecognizerIntent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import java.io.File
import java.text.DateFormat
import java.util.Date

private val Navy = Color(0xFF0B1230)
private val Sky = Color(0xFF1F8FD6)
private val Violet = Color(0xFF7C6CF0)

private val LightColors = lightColorScheme(
    primary = Navy, onPrimary = Color.White, secondary = Sky, background = Color(0xFFF3F6FE), onBackground = Navy,
    surface = Color.White, onSurface = Navy, surfaceVariant = Color(0xFFE6ECFA), onSurfaceVariant = Color(0xFF3B4566),
    primaryContainer = Navy, onPrimaryContainer = Color.White,
)
private val DarkColors = darkColorScheme(
    primary = Sky, onPrimary = Navy, secondary = Sky, background = Color(0xFF0B1230), onBackground = Color(0xFFE8EEFF),
    surface = Color(0xFF141C3F), onSurface = Color(0xFFE8EEFF), surfaceVariant = Color(0xFF1E2850), onSurfaceVariant = Color(0xFFB4BFE0),
    primaryContainer = Color(0xFF1F5E96), onPrimaryContainer = Color.White,
)

class MainActivity : ComponentActivity() {
    private val vm: ChatViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handle(intent)
        setContent {
            MaterialTheme(colorScheme = if (androidx.compose.foundation.isSystemInDarkTheme()) DarkColors else LightColors) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    if (vm.session == null) SignIn() else Home()
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); handle(intent) }

    /** shmsw://auth?code=...  (or ?error_description=...) comes back from the browser. */
    private fun handle(i: Intent?) {
        val u: Uri = i?.data ?: return
        if (u.scheme != "shmsw") return
        u.getQueryParameter("code")?.let { vm.onOAuthCode(it) }
            ?: u.getQueryParameter("error_description")?.let { vm.onOAuthError(it) }
        setIntent(Intent())
    }

    private fun openBrowser(provider: String) {
        CustomTabsIntent.Builder().build().launchUrl(this, vm.api.beginOAuth(provider))
    }

    // ------------------------------------------------------------------ sign-in
    @Composable
    private fun SignIn() {
        Column(
            Modifier.fillMaxSize().padding(28.dp),
            verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Text("shmsw", fontSize = 40.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(8.dp))
            Text("مساعدك الذكي على الهاتف", color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(36.dp))
            Button({ openBrowser("google") }, Modifier.fillMaxWidth().height(52.dp), enabled = !vm.busy) { Text("الدخول عبر Google") }
            Spacer(Modifier.height(12.dp))
            OutlinedButton({ openBrowser("github") }, Modifier.fillMaxWidth().height(52.dp), enabled = !vm.busy) { Text("الدخول عبر GitHub") }
            if (vm.busy) { Spacer(Modifier.height(20.dp)); CircularProgressIndicator() }
            vm.error?.let { Spacer(Modifier.height(16.dp)); Text(it, color = MaterialTheme.colorScheme.error) }
        }
    }

    // ------------------------------------------------------------------ navigation
    @Composable
    private fun Home() {
        BackHandler(vm.screen != Screen.CHAT) { vm.screen = Screen.CHAT }
        when (vm.screen) {
            Screen.CHAT -> Chat()
            Screen.MEMORY -> MemoryScreen()
            Screen.LOG -> LogScreen()
            Screen.SETTINGS -> SettingsScreen()
        }
        vm.pending?.let { SendConsent(it) }
    }

    // ------------------------------------------------------------------ chat
    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun Chat() {
        val list = rememberLazyListState()
        LaunchedEffect(vm.items.size, vm.status) { if (vm.items.isNotEmpty()) list.animateScrollToItem(vm.items.size - 1) }
        var menu by remember { mutableStateOf(false) }
        Scaffold(
            containerColor = MaterialTheme.colorScheme.background,
            topBar = {
                TopAppBar(
                    title = { ModelPicker() },
                    actions = {
                        // Emergency stop is always one tap away while anything is running.
                        if (vm.busy || vm.status == Status.AWAITING || vm.attachment != null || vm.status == Status.LISTENING)
                            FilledTonalButton({ vm.stopAll() }, colors = ButtonDefaults.filledTonalButtonColors(containerColor = MaterialTheme.colorScheme.errorContainer, contentColor = MaterialTheme.colorScheme.onErrorContainer)) { Text("إيقاف") }
                        Box {
                            TextButton({ menu = true }) { Text("⋮", fontSize = 22.sp) }
                            DropdownMenu(menu, { menu = false }) {
                                DropdownMenuItem({ Text("محادثة جديدة") }, { menu = false; vm.newChat() })
                                DropdownMenuItem({ Text("الذاكرة") }, { menu = false; vm.open(Screen.MEMORY) })
                                DropdownMenuItem({ Text("السجل") }, { menu = false; vm.open(Screen.LOG) })
                                DropdownMenuItem({ Text("الإعدادات") }, { menu = false; vm.open(Screen.SETTINGS) })
                                DropdownMenuItem({ Text("خروج") }, { menu = false; vm.signOut() })
                            }
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surface),
                )
            },
            bottomBar = { Composer() },
        ) { pad ->
            Column(Modifier.padding(pad).fillMaxSize()) {
                StatusStrip()
                vm.quota?.let { QuotaBar(it) }
                if (vm.items.isEmpty()) {
                    Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                        Text("اكتب رسالتك، أو أرفق صورة أو ملفاً", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                } else {
                    LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list, contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        items(vm.items.toList()) { when (it) { is Bubble -> BubbleView(it); is ActionItem -> ActionCard(it) } }
                    }
                }
                vm.error?.let { Text(it, Modifier.padding(horizontal = 16.dp, vertical = 6.dp), color = MaterialTheme.colorScheme.error) }
            }
        }
    }

    @Composable
    private fun StatusStrip() {
        val color = when (vm.status) {
            Status.READY, Status.DONE -> Color(0xFF2E9E6B)
            Status.FAILED, Status.STOPPED -> MaterialTheme.colorScheme.error
            Status.AWAITING -> Color(0xFFD98A00)
            else -> Violet
        }
        Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(horizontal = 16.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(9.dp).clip(CircleShape).background(color))
            Spacer(Modifier.width(8.dp))
            Text(vm.status.label, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }

    @Composable
    private fun ModelPicker() {
        var open by remember { mutableStateOf(false) }
        val current = vm.models.firstOrNull { it.slug == vm.selected } ?: vm.models.firstOrNull { it.isDefault } ?: vm.models.firstOrNull()
        Box {
            TextButton({ open = true }, enabled = vm.models.isNotEmpty()) { Text(current?.name ?: "لا توجد نماذج", fontWeight = FontWeight.SemiBold) }
            DropdownMenu(open, { open = false }) {
                vm.models.forEach { m -> DropdownMenuItem({ Text(m.name) }, { vm.selected = m.slug; open = false }) }
            }
        }
    }

    @Composable
    private fun QuotaBar(q: Quota) {
        val limit = q.limitDaily
        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(horizontal = 16.dp, vertical = 8.dp)) {
            Text(
                if (limit == null) "توكنات اليوم: ${q.usedDaily} (بلا حد)" else "توكنات اليوم: ${q.usedDaily} من $limit",
                fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (limit != null && limit > 0) {
                Spacer(Modifier.height(4.dp))
                LinearProgressIndicator(progress = { (q.usedDaily.toFloat() / limit).coerceIn(0f, 1f) }, Modifier.fillMaxWidth(), color = Sky)
            }
        }
    }

    @Composable
    private fun BubbleView(m: Bubble) {
        val mine = m.role == "user"
        Row(Modifier.fillMaxWidth(), horizontalArrangement = if (mine) Arrangement.Start else Arrangement.End) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = if (mine) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
                contentColor = if (mine) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.widthIn(max = 320.dp),
            ) {
                Column(Modifier.padding(12.dp)) {
                    m.attachment?.let { Text("📎 $it", fontSize = 12.sp, modifier = Modifier.padding(bottom = 4.dp)) }
                    Text(m.text)
                }
            }
        }
    }

    /** An action the model suggested. Nothing runs until the user taps "تنفيذ". */
    @Composable
    private fun ActionCard(a: ActionItem) {
        Card(Modifier.fillMaxWidth(), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant)) {
            Column(Modifier.padding(14.dp)) {
                Text("إجراء مقترح", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Text(Registry.describe(a.proposal), fontWeight = FontWeight.SemiBold)
                if (a.untrustedContext && a.state == ActionState.PENDING)
                    Text("⚠ جاء هذا الاقتراح بعد إرسال ملف أو صورة. تأكد أنك تريده فعلاً.", fontSize = 12.sp, color = Color(0xFFD98A00), modifier = Modifier.padding(top = 6.dp))
                when (a.state) {
                    ActionState.PENDING -> Row(Modifier.padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button({ vm.approve(a) }) { Text("تنفيذ") }
                        OutlinedButton({ vm.reject(a) }) { Text("رفض") }
                    }
                    ActionState.DONE -> Text("✓ ${a.result}", Modifier.padding(top = 8.dp), color = Color(0xFF2E9E6B))
                    ActionState.FAILED -> Text("✗ ${a.result}", Modifier.padding(top = 8.dp), color = MaterialTheme.colorScheme.error)
                    ActionState.REJECTED -> Text("تم الرفض", Modifier.padding(top = 8.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }

    // ------------------------------------------------------------------ composer
    @Composable
    private fun Composer() {
        val ctx = LocalContext.current
        var plus by remember { mutableStateOf(false) }
        var cameraAsk by remember { mutableStateOf(false) }
        var shotFile by remember { mutableStateOf<File?>(null) }

        val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
            if (uri == null) return@rememberLauncherForActivityResult
            runCatching { ctx.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
            vm.attach(uri, fromPicker = true)
        }
        val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
            val f = shotFile
            if (ok && f != null) vm.attach(FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", f), fromPicker = false) else vm.onCameraCancelled()
        }
        val voice = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
            vm.setListening(false)
            if (r.resultCode == Activity.RESULT_OK) {
                r.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.let { vm.draft = (vm.draft + " " + it).trim() }
            }
        }

        if (cameraAsk) AlertDialog(
            onDismissRequest = { cameraAsk = false },
            title = { Text("التقاط صورة") },
            text = { Text("سيفتح التطبيق كاميرا الهاتف لالتقاط صورة واحدة. لن تُرسل الصورة إلى الذكاء الاصطناعي إلا بعد أن تراجع ما سيُرسل وتوافق.") },
            confirmButton = {
                TextButton({
                    cameraAsk = false
                    val dir = File(ctx.cacheDir, "shots").apply { mkdirs() }
                    val f = File(dir, "shot.jpg"); shotFile = f
                    vm.status = Status.PREPARING
                    camera.launch(FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", f))
                }) { Text("فتح الكاميرا") }
            },
            dismissButton = { TextButton({ cameraAsk = false }) { Text("إلغاء") } },
        )

        Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).navigationBarsPadding().imePadding()) {
            vm.attachment?.let { a ->
                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("📎 ${a.name} · ${kindLabel(a)}", Modifier.weight(1f), fontSize = 13.sp)
                    TextButton(vm::clearAttachment) { Text("إزالة") }
                }
            }
            Row(Modifier.fillMaxWidth().padding(10.dp), verticalAlignment = Alignment.Bottom) {
                Box {
                    OutlinedButton({ plus = true }, Modifier.height(56.dp), contentPadding = PaddingValues(horizontal = 14.dp)) { Text("＋", fontSize = 20.sp) }
                    DropdownMenu(plus, { plus = false }) {
                        DropdownMenuItem({ Text("التقاط صورة بالكاميرا") }, { plus = false; cameraAsk = true })
                        DropdownMenuItem({ Text("اختيار ملف أو صورة") }, {
                            plus = false
                            picker.launch(arrayOf("image/*", "application/pdf", "text/*", "application/json", "application/xml"))
                        })
                    }
                }
                Spacer(Modifier.width(6.dp))
                OutlinedTextField(
                    vm.draft, { vm.draft = it }, Modifier.weight(1f), placeholder = { Text("اكتب رسالة…") },
                    maxLines = 5, shape = RoundedCornerShape(20.dp),
                )
                Spacer(Modifier.width(6.dp))
                OutlinedButton({
                    val i = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                        .putExtra(RecognizerIntent.EXTRA_PROMPT, "تحدّث الآن")
                    try { vm.setListening(true); voice.launch(i) } catch (e: ActivityNotFoundException) {
                        vm.setListening(false); vm.error = "لا يوجد تطبيق للتعرف على الصوت على هذا الهاتف"
                    }
                }, Modifier.height(56.dp), contentPadding = PaddingValues(horizontal = 14.dp)) { Text("🎤") }
                Spacer(Modifier.width(6.dp))
                Button(vm::send, enabled = !vm.busy && (vm.draft.isNotBlank() || vm.attachment != null), modifier = Modifier.height(56.dp)) { Text("إرسال") }
            }
        }
    }

    private fun kindLabel(a: Attachment) = when (a.kind) {
        "image" -> "صورة"
        "pdf" -> "PDF (${a.images.size} صفحات)"
        else -> "نص${if (a.truncated) " (مقتطع)" else ""}"
    }

    // ------------------------------------------------------------------ consent before anything leaves the phone
    @Composable
    private fun SendConsent(p: PendingSend) {
        AlertDialog(
            onDismissRequest = vm::cancelSend,
            title = { Text("إرسال إلى الذكاء الاصطناعي؟") },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("سيُرسل إلى الخادم السحابي ما يلي فقط:")
                    if (p.text.isNotEmpty()) Text("• رسالتك: «${p.text.take(120)}»")
                    p.attachment?.let { a ->
                        Text("• ${kindLabel(a)}: ${a.name} (حوالي ${a.approxKb} ك.ب)")
                        a.text?.let { Text("«${it.take(200).replace('\n', ' ')}…»", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                        if (a.kind == "pdf") Text("تُرسل الصفحات كصور.", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    if (p.memory.isNotEmpty()) Text("• ${p.memory.size} عنصر من ذاكرتك المحلية (يمكنك إيقاف ذلك من الإعدادات)")
                    Text("لا يُرسل أي شيء آخر من هاتفك.", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            },
            confirmButton = { TextButton(vm::confirmSend) { Text("إرسال") } },
            dismissButton = { TextButton(vm::cancelSend) { Text("إلغاء") } },
        )
    }

    // ------------------------------------------------------------------ secondary screens
    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun Page(title: String, content: @Composable ColumnScope.() -> Unit) {
        Scaffold(
            containerColor = MaterialTheme.colorScheme.background,
            topBar = {
                TopAppBar(
                    title = { Text(title) },
                    navigationIcon = { TextButton({ vm.screen = Screen.CHAT }) { Text("رجوع") } },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.surface),
                )
            },
        ) { pad -> Column(Modifier.padding(pad).fillMaxSize().padding(16.dp), content = content) }
    }

    @Composable
    private fun MemoryScreen() = Page("الذاكرة المحلية") {
        var text by remember { mutableStateOf("") }
        Text("تُحفظ هنا على هاتفك فقط، مشفّرة. لا تُرسل للسحابة إلا إذا فعّلت ذلك من الإعدادات.", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(Modifier.padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(text, { text = it.take(300) }, Modifier.weight(1f), placeholder = { Text("أضف معلومة…") }, singleLine = true)
            Spacer(Modifier.width(8.dp))
            Button({ vm.addMemory(text); text = "" }, enabled = text.isNotBlank()) { Text("حفظ") }
        }
        if (vm.memoryItems.isEmpty()) Text("لا توجد عناصر محفوظة.", color = MaterialTheme.colorScheme.onSurfaceVariant)
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(vm.memoryItems, key = { it.id }) { m ->
                Card(Modifier.fillMaxWidth()) {
                    Row(Modifier.padding(start = 14.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(m.text, Modifier.weight(1f))
                        TextButton({ vm.deleteMemory(m.id) }) { Text("حذف", color = MaterialTheme.colorScheme.error) }
                    }
                }
            }
        }
    }

    @Composable
    private fun LogScreen() = Page("سجل العمليات") {
        val fmt = remember { DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT) }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("ما طلبته، وما نُفّذ، وما شُورك مع السحابة. محفوظ على هاتفك فقط.", Modifier.weight(1f), fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            TextButton(vm::clearLog, enabled = vm.auditItems.isNotEmpty()) { Text("مسح") }
        }
        if (vm.auditItems.isEmpty()) Text("السجل فارغ.", Modifier.padding(top = 12.dp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        LazyColumn(Modifier.padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(vm.auditItems) { e ->
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(12.dp)) {
                        Text("${auditLabel(e.type)} · ${fmt.format(Date(e.time))}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(e.summary)
                    }
                }
            }
        }
    }

    private fun auditLabel(t: String) = when (t) {
        "sent_to_cloud" -> "أُرسل للسحابة"
        "send_cancelled" -> "إلغاء إرسال"
        "action_proposed" -> "إجراء مقترح"
        "action_approved" -> "وافقت على إجراء"
        "action_rejected" -> "رفضت إجراء"
        "action_done" -> "نُفّذ"
        "action_failed" -> "فشل التنفيذ"
        "stop" -> "إيقاف طارئ"
        else -> t
    }

    @Composable
    private fun SettingsScreen() = Page("الإعدادات") {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("إرسال الذاكرة المحلية مع كل طلب", fontWeight = FontWeight.SemiBold)
                Text("مغلق افتراضياً. عند تفعيله يُطلب منك تأكيد كل إرسال يتضمن الذاكرة.", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Switch(vm.shareMemory, vm::setShareMemory)
        }
        Spacer(Modifier.height(20.dp))
        Text("الحساب: ${vm.session?.email.orEmpty()}", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.height(20.dp))
        Text("الكاميرا والملفات والصوت تعمل عبر شاشات النظام نفسها، فلا يملك التطبيق صلاحية دائمة عليها.", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
