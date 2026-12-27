package design.tondo.android

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.*

class MainActivity:ComponentActivity() {
    private val app:AppModel by viewModels()
    private val notifications=registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted -> if(granted) app.updateFollowAgents(true) }
    fun followAgents() {
        if(Build.VERSION.SDK_INT>=33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=android.content.pm.PackageManager.PERMISSION_GRANTED)
            notifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        else app.updateFollowAgents(true)
    }
    override fun onCreate(savedInstanceState:Bundle?) {
        super.onCreate(savedInstanceState);enableEdgeToEdge()
        if(savedInstanceState==null) handle(intent)
        setContent { TondoTheme { TondoApp(app) } }
    }
    override fun onNewIntent(intent:Intent) { super.onNewIntent(intent);setIntent(intent);handle(intent) }
    private fun handle(intent:Intent) {
        intent.data?.let { if(it.scheme=="tondo" && it.host=="auth") app.handleAuth(it) }
        intent.getStringExtra("canvasId")?.let { app.openBoard(it) }
    }
    override fun onStart() { super.onStart();app.updateForeground(true) }
    override fun onStop() { app.updateForeground(false);super.onStop() }
}

@Composable fun TondoApp(app:AppModel) {
    Surface(Modifier.fillMaxSize(),color=MaterialTheme.colorScheme.background) {
        val library = rememberSaveableStateHolder()
        when {
            app.needsServer -> ServerWelcome(app)
            app.settings->SettingsScreen(app)
            app.board!=null->CanvasScreen(app,app.board!!)
            app.loading->Column(Modifier.fillMaxSize(),horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.Center) { Wordmark();Spacer(Modifier.height(24.dp));CircularProgressIndicator(Modifier.size(20.dp),strokeWidth=2.dp) }
            app.user==null->SignInScreen(app)
            else -> library.SaveableStateProvider(app.client.server.origin + "/" + app.user?.optString("id")) {
                LibraryScreen(app)
            }
        }
        app.error?.let { message -> AlertDialog(onDismissRequest={app.error=null},title={Text("Couldn’t finish")},text={Text(message)},confirmButton={TextButton(onClick={app.error=null}) {Text("OK")} }) }
    }
}
fun openBrowser(context:android.content.Context,url:String) { CustomTabsIntent.Builder().build().launchUrl(context,Uri.parse(url)) }

@Composable private fun ServerWelcome(app: AppModel) {
    var address by rememberSaveable { mutableStateOf("") }
    var error by rememberSaveable { mutableStateOf<String?>(null) }
    val focus = LocalFocusManager.current
    fun connect() {
        val origin = try {
            ServerAddress.parse(address, BuildConfig.DEBUG).origin
        } catch (e: IllegalArgumentException) {
            error = e.message
            return
        } catch (e: IllegalStateException) {
            error = e.message
            return
        }
        focus.clearFocus()
        app.action { app.changeServer(origin) }
    }
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center
    ) {
        Column(Modifier.widthIn(max = 424.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            Wordmark()
            Text("Connect to your server", style = MaterialTheme.typography.headlineLarge,
                modifier = Modifier.padding(top = 12.dp).semantics { heading() })
            Text("Enter the web address where you use Tondo. You’ll sign in there next.",
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            OutlinedTextField(
                value = address, onValueChange = { address = it; error = null },
                label = { Text("Server address") }, placeholder = { Text("https://design.example.com") },
                isError = error != null, singleLine = true, modifier = Modifier.fillMaxWidth(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { connect() }), shape = MaterialTheme.shapes.medium
            )
            error?.let { Text(it, color = MaterialTheme.colorScheme.error) }
            Button(onClick = ::connect, enabled = address.isNotBlank(), shape = MaterialTheme.shapes.medium,
                modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp)) { Text("Continue") }
        }
    }
}

@Composable private fun SignInScreen(app:AppModel) {
    var email by rememberSaveable { mutableStateOf("") };var password by remember { mutableStateOf("") };var name by rememberSaveable { mutableStateOf("") }
    var register by rememberSaveable { mutableStateOf(false) };var busy by remember { mutableStateOf(false) }
    val context=LocalContext.current
    val focus = LocalFocusManager.current
    val ready = !busy && email.isNotBlank() && password.isNotBlank() && (!register || name.isNotBlank())
    fun submit() {
        if (!ready) return
        focus.clearFocus()
        busy = true
        app.action {
            try {
                app.signIn(email, password, if (register) name else null)
                password = ""
            } finally { busy = false }
        }
    }
    val providers=listOf("google" to "Google","microsoft" to "Microsoft","github" to "GitHub","apple" to "Apple","oidc" to (app.providers.string("displayName") ?: "SSO"))
        .filter {app.providers.optBoolean(if(it.first=="oidc") "enabled" else it.first)}
    Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal=28.dp),horizontalAlignment=Alignment.CenterHorizontally) {
        Column(Modifier.widthIn(max=424.dp).fillMaxWidth()) {
            Row(Modifier.fillMaxWidth().padding(top=16.dp),verticalAlignment=Alignment.CenterVertically) {
                Wordmark();Spacer(Modifier.weight(1f));Tool("Server settings",TondoIcons.Settings) {app.settings=true}
            }
            Text(if (register) "Create your account" else "Welcome back",
                style = MaterialTheme.typography.headlineLarge,
                modifier = Modifier.padding(top = 32.dp).semantics { heading() })
            Text(app.client.server.origin, style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 6.dp, bottom = 24.dp))
            Column(verticalArrangement=Arrangement.spacedBy(10.dp)) {
                providers.forEach { (id,label) ->
                    OutlinedButton(onClick={openBrowser(context,app.providerUrl(id).toString())},enabled=!busy,
                        shape=RoundedCornerShape(10.dp),border=BorderStroke(1.dp,MaterialTheme.colorScheme.outline),modifier=Modifier.fillMaxWidth().heightIn(min=50.dp)) {
                        when(id) {
                            "google"->Image(painterResource(R.drawable.google_mark),null,Modifier.size(18.dp))
                            "microsoft"->Image(painterResource(R.drawable.microsoft_mark),null,Modifier.size(18.dp))
                            "github"->Icon(painterResource(R.drawable.github_mark),null,Modifier.size(18.dp))
                            "apple"->Icon(painterResource(R.drawable.apple_mark),null,Modifier.size(18.dp))
                            else->Icon(TondoIcons.Key,null,Modifier.size(18.dp))
                        }
                        Spacer(Modifier.width(10.dp));Text("Continue with $label",fontWeight=FontWeight.SemiBold)
                    }
                }
            }
            if(providers.isNotEmpty()) Row(Modifier.padding(vertical=22.dp),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(14.dp)) {
                HorizontalDivider(Modifier.weight(1f));Text("or",style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.onSurfaceVariant);HorizontalDivider(Modifier.weight(1f))
            }
            Column(verticalArrangement=Arrangement.spacedBy(12.dp)) {
                if(register) OutlinedTextField(name,{name=it},label={Text("Name")},keyboardOptions=KeyboardOptions(imeAction=ImeAction.Next),singleLine=true,shape=RoundedCornerShape(10.dp),modifier=Modifier.fillMaxWidth())
                OutlinedTextField(email,{email=it},label={Text("Email")},keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Email,imeAction=ImeAction.Next),singleLine=true,shape=RoundedCornerShape(10.dp),modifier=Modifier.fillMaxWidth())
                OutlinedTextField(password,{password=it},label={Text("Password")},visualTransformation=PasswordVisualTransformation(),keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Password,imeAction=ImeAction.Done),keyboardActions=KeyboardActions(onDone={submit()}),singleLine=true,shape=RoundedCornerShape(10.dp),modifier=Modifier.fillMaxWidth())
                Button(onClick=::submit,enabled=ready,
                    shape=RoundedCornerShape(10.dp),modifier=Modifier.fillMaxWidth().padding(top=6.dp).heightIn(min=50.dp)) {
                    Text(if(busy) "Connecting…" else if(register) "Create account" else "Sign in",fontWeight=FontWeight.SemiBold)
                }
                TextButton(enabled=!busy,onClick={register=!register},modifier=Modifier.fillMaxWidth()) {Text(if(register) "Already have an account? Sign in" else "New to Tondo? Create an account",fontSize=12.sp)}
            }
            Spacer(Modifier.height(28.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun SettingsScreen(app:AppModel) {
    BackHandler {app.settings=false}
    val context=LocalContext.current
    var server by rememberSaveable {mutableStateOf(app.client.server.origin)};var delete by remember {mutableStateOf(false)};var passwordRequired by remember {mutableStateOf(false)}
    var password by remember {mutableStateOf("")}
    Scaffold(topBar={TopAppBar(title={Text("Settings")},navigationIcon={Tool("Back",TondoIcons.ArrowBack) {app.settings=false}})}) {padding ->
        Column(Modifier.padding(padding).consumeWindowInsets(padding).imePadding().fillMaxWidth().wrapContentWidth().widthIn(max=640.dp).fillMaxWidth().verticalScroll(rememberScrollState()).padding(24.dp),verticalArrangement=Arrangement.spacedBy(18.dp)) {
            app.user?.let {Text(it.optString("name"),style=MaterialTheme.typography.headlineSmall);Text(it.optString("email"),color=MaterialTheme.colorScheme.onSurfaceVariant)}
            Text("Server",fontWeight=FontWeight.SemiBold)
            OutlinedTextField(server,{server=it},label={Text("Server address")},singleLine=true,modifier=Modifier.fillMaxWidth(),keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Uri))
            Button(onClick={app.action {app.changeServer(server)}},enabled=server.trimEnd('/')!=app.client.server.origin) {Text("Use this server")}
            if(app.user!=null) {
                HorizontalDivider()
                ListItem(headlineContent={Text("Follow working agents")},supportingContent={Text("Keep a notification with task progress while Tondo is in the background.")},trailingContent={Switch(app.followAgents,{if(it) (context as? MainActivity)?.followAgents() else app.updateFollowAgents(false)})})
                OutlinedButton(onClick={openBrowser(context,app.client.server.origin+"/account")},modifier=Modifier.fillMaxWidth()) {Text("Model accounts and billing")}
                OutlinedButton(onClick={app.action {app.signOut()}},modifier=Modifier.fillMaxWidth()) {Text("Sign out")}
            }
            HorizontalDivider()
            listOf("Privacy policy" to "/privacy","Terms of service" to "/terms").forEach { (label,path) -> TextButton(onClick={openBrowser(context,app.client.server.origin+path)}) {Text(label)} }
            TextButton(onClick={openBrowser(context,"https://github.com/edgefloor/tondo/issues")}) {Text("Report a Tondo issue")}
            if(app.user!=null) TextButton(onClick={app.action {passwordRequired=app.hasPassword();delete=true}},colors=ButtonDefaults.textButtonColors(contentColor=MaterialTheme.colorScheme.error)) {Text("Delete account")}
            Text("Tondo ${BuildConfig.VERSION_NAME}",style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    if(delete) ActionDialog("Delete your account?",{delete=false},"Delete account",{app.deleteAccount(if(passwordRequired) password else null);delete=false}) {
        Text("This permanently deletes your account and canvases only you can access.")
        if(passwordRequired) OutlinedTextField(password,{password=it},label={Text("Password")},visualTransformation=PasswordVisualTransformation())
    }
}

@Composable fun ActionDialog(title:String,onDismiss:()->Unit,label:String="Save",onConfirm:suspend ()->Unit,content:@Composable ColumnScope.()->Unit) {
    var busy by remember {mutableStateOf(false)};var error by remember {mutableStateOf<String?>(null)};val scope=rememberCoroutineScope()
    AlertDialog(onDismissRequest={if(!busy) onDismiss()},title={Text(title)},text={Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)) {content();error?.let {Text(it,color=MaterialTheme.colorScheme.error)}}},
        confirmButton={TextButton(onClick={busy=true;error=null;scope.launch {try {onConfirm()} catch(e:CancellationException) {throw e} catch(e:Exception) {error=e.message} finally {busy=false}}},enabled=!busy) {Text(if(busy) "Working…" else label)}},
        dismissButton={TextButton(onClick=onDismiss,enabled=!busy) {Text("Cancel")}})
}
@Composable fun TextEntryDialog(title:String,label:String,initial:String,onDismiss:()->Unit,onSave:suspend (String)->Unit) {
    var text by rememberSaveable(initial) {mutableStateOf(initial)}
    ActionDialog(title,onDismiss,onConfirm={require(text.isNotBlank()) {"Enter a name."};onSave(text.trim())}) {OutlinedTextField(text,{text=it},label={Text(label)},singleLine=true)}
}
@Composable fun ConfirmDialog(title:String,description:String,onDismiss:()->Unit,onConfirm:suspend ()->Unit) {
    ActionDialog(title,onDismiss,"Delete",onConfirm) {Text(description)}
}
