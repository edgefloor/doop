package design.tondo.android

import android.graphics.BitmapFactory
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*
import org.json.JSONObject

@Composable private fun WorkspaceRail(app: AppModel, selected: String?, select: (String?) -> Unit) {
    Surface(Modifier.padding(12.dp).width(232.dp).fillMaxHeight(),
        shape = MaterialTheme.shapes.extraLarge, border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) {
        Column(Modifier.padding(12.dp).verticalScroll(rememberScrollState())) {
            Box(Modifier.padding(horizontal = 16.dp, vertical = 18.dp)) { Wordmark() }
            NavigationDrawerItem(
                label = { Text("All canvases") }, selected = selected == null, onClick = { select(null) },
                icon = { Icon(TondoIcons.Dashboard, null) }, shape = MaterialTheme.shapes.medium
            )
            if (app.workspaces.isNotEmpty()) {
                Text("Workspaces", style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(start = 16.dp, top = 24.dp, bottom = 8.dp).semantics { heading() })
                app.workspaces.forEach { space ->
                    val id = space.getString("id")
                    NavigationDrawerItem(
                        label = { Text(space.optString("name"), maxLines = 2, overflow = TextOverflow.Ellipsis) },
                        selected = selected == id, onClick = { select(id) }, shape = MaterialTheme.shapes.medium,
                        icon = { Icon(TondoIcons.Layers, null) }
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun LibraryScreen(app: AppModel) {
    var search by rememberSaveable { mutableStateOf("") }
    var workspace by rememberSaveable { mutableStateOf<String?>(null) }
    var newCanvas by remember { mutableStateOf(false) }
    var rename by remember { mutableStateOf<JSONObject?>(null) }
    var deleting by remember { mutableStateOf<JSONObject?>(null) }
    var workspaceMenu by remember { mutableStateOf(false) }
    var working by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }
    val context = LocalContext.current
    val focus = LocalFocusManager.current
    val grid = rememberLazyGridState()
    val scope = rememberCoroutineScope()
    val selected = app.workspaces.find { it.optString("id") == workspace }
    val title = selected?.string("name") ?: "All canvases"
    LaunchedEffect(selected) { if (selected == null) workspace = null }
    fun selectSpace(id: String?) {
        workspace = id
        workspaceMenu = false
        focus.clearFocus()
        scope.launch { grid.scrollToItem(0) }
    }
    BackHandler(enabled = search.isNotEmpty() || workspace != null) {
        if (search.isNotEmpty()) search = "" else selectSpace(null)
    }
    val visible = app.canvases.filter {
        it.optString("name").contains(search.trim(), true) &&
            (workspace == null || it.string("workspaceId") == workspace)
    }
    BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding()) {
        val wide = maxWidth >= 880.dp
        Row(Modifier.fillMaxSize()) {
            if (wide) WorkspaceRail(app, workspace, ::selectSpace)
            Scaffold(
                modifier = Modifier.weight(1f), contentWindowInsets = WindowInsets(0, 0, 0, 0),
                topBar = {
                    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 8.dp, bottom = 8.dp),
                        verticalAlignment = Alignment.CenterVertically) {
                        Box(Modifier.weight(1f)) {
                            if (wide) Text(title, style = MaterialTheme.typography.headlineMedium, maxLines = 2,
                                overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
                            else Wordmark()
                        }
                        Tool("Working agents", TondoIcons.AutoAwesome) { working = true }
                        if (refreshing) Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                        } else Tool("Refresh library", TondoIcons.Refresh) {
                            refreshing = true
                            app.action { try { app.reload() } finally { refreshing = false } }
                        }
                        Tool("Settings", TondoIcons.Settings) { app.settings = true }
                    }
                },
                floatingActionButton = {
                    ExtendedFloatingActionButton(
                        onClick = { newCanvas = true }, shape = MaterialTheme.shapes.large,
                        containerColor = MaterialTheme.colorScheme.primary,
                        contentColor = MaterialTheme.colorScheme.onPrimary
                    ) {
                        Icon(TondoIcons.Add, null)
                        Spacer(Modifier.width(10.dp))
                        Text("New canvas")
                    }
                }
            ) { padding ->
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(252.dp), state = grid,
                    modifier = Modifier.padding(padding).fillMaxSize(),
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 104.dp),
                    verticalArrangement = Arrangement.spacedBy(16.dp), horizontalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    item(span = { GridItemSpan(maxLineSpan) }) {
                        Column {
                            if (!wide) {
                                Box {
                                    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp)
                                        .clickable(enabled = app.workspaces.isNotEmpty()) { workspaceMenu = true }
                                        .semantics { heading() }, verticalAlignment = Alignment.CenterVertically) {
                                        Text(title, style = MaterialTheme.typography.headlineMedium, maxLines = 2,
                                            overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                                        if (app.workspaces.isNotEmpty()) Icon(TondoIcons.ExpandMore, "Choose workspace")
                                    }
                                    DropdownMenu(workspaceMenu, { workspaceMenu = false }) {
                                        DropdownMenuItem(text = { Text("All canvases") }, onClick = { selectSpace(null) })
                                        app.workspaces.forEach { space ->
                                            DropdownMenuItem(text = { Text(space.optString("name")) },
                                                onClick = { selectSpace(space.getString("id")) })
                                        }
                                    }
                                }
                            }
                            OutlinedTextField(
                                value = search, onValueChange = { search = it },
                                placeholder = { Text("Search canvases") }, leadingIcon = { Icon(TondoIcons.Search, null) },
                                trailingIcon = if (search.isEmpty()) null else {
                                    { Tool("Clear search", TondoIcons.Close) { search = "" } }
                                },
                                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                                keyboardActions = KeyboardActions(onSearch = { focus.clearFocus() }),
                                singleLine = true, shape = MaterialTheme.shapes.large, modifier = Modifier.fillMaxWidth()
                            )
                        }
                    }
                    if (visible.isEmpty()) item(span = { GridItemSpan(maxLineSpan) }) {
                        Column(Modifier.fillMaxWidth().padding(vertical = 44.dp),
                            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            if (search.isBlank()) TondoLogo(40)
                            else Icon(TondoIcons.Search, null, Modifier.size(32.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                            Text(if (search.isBlank()) "No canvases yet" else "No matching canvases",
                                style = MaterialTheme.typography.titleLarge)
                            if (search.isNotBlank()) TextButton(onClick = { search = ""; focus.clearFocus() }) { Text("Reset search") }
                            else Text("Choose New canvas to start designing.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                    items(visible,key={it.getString("id")}) { canvas ->
                        var menu by remember {mutableStateOf(false)}
                        Card(onClick={app.openBoard(canvas.getString("id"))},shape=RoundedCornerShape(16.dp),border=BorderStroke(1.dp,MaterialTheme.colorScheme.outlineVariant),colors=CardDefaults.cardColors(containerColor=MaterialTheme.colorScheme.surface)) {
                            CanvasPreview(app.client,canvas.string("previewFrameId"),canvas.optBoolean("fitPreview"),Modifier.fillMaxWidth().aspectRatio(1.6f))
                            Row(Modifier.padding(start=18.dp,end=6.dp,top=12.dp,bottom=16.dp),verticalAlignment=Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text(canvas.optString("name","Untitled canvas"),style=MaterialTheme.typography.titleMedium,maxLines=2,overflow=TextOverflow.Ellipsis)
                                    val count = canvas.optInt("frameCount")
                                    Text((if (count == 1) "1 frame" else "$count frames")+(if(canvas.optBoolean("shared")) " · Shared with you" else ""),style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.onSurfaceVariant,modifier=Modifier.padding(top=6.dp))
                                }
                                Box { Tool("Canvas actions",TondoIcons.MoreVert) {menu=true}
                                    DropdownMenu(menu,{menu=false}) {
                                        DropdownMenuItem(text={Text("Rename")},onClick={menu=false;rename=canvas})
                                        DropdownMenuItem(text={Text("Duplicate")},onClick={menu=false;app.action {app.client.data("/api/canvases/${canvas.getString("id")}/duplicate","POST");app.reload()}})
                                        DropdownMenuItem(text={Text("Share link")},onClick={menu=false;SelectionActions.shareText(context,app.client.server.origin+"/c/"+canvas.getString("id"))})
                                        DropdownMenuItem(text={Text("Delete")},onClick={menu=false;deleting=canvas})
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    if(newCanvas) TextEntryDialog("New canvas","Canvas name","",{newCanvas=false}) { app.createCanvas(it,workspace);newCanvas=false }
    rename?.let { c -> TextEntryDialog("Rename canvas","Canvas name",c.optString("name"),{rename=null}) {app.client.data("/api/canvases/${c.getString("id")}","PATCH",obj("name" to it));app.reload();rename=null} }
    deleting?.let { c -> ConfirmDialog("Delete ${c.optString("name")}?","This deletes the canvas and its frames for everyone.",{deleting=null}) {app.client.data("/api/canvases/${c.getString("id")}","DELETE");app.reload();deleting=null} }
    if(working) ModalBottomSheet(onDismissRequest={working=false}) {Column(Modifier.padding(24.dp).verticalScroll(rememberScrollState())) {
        Text("Working agents",style=MaterialTheme.typography.headlineSmall)
        val active=app.canvases.filter { it.objects("activeTasks").isNotEmpty() }
        if(active.isEmpty()) Text("No agents are working right now.",Modifier.padding(vertical=24.dp))
        active.forEach { c -> ListItem(headlineContent={Text(c.optString("name"))},supportingContent={Text(c.objects("activeTasks").joinToString {it.optString("agentName")})},modifier=Modifier.clickable {working=false;app.openBoard(c.getString("id"))}) }
    } }
}

@Composable private fun CanvasPreview(client:TondoClient,id:String?,fit:Boolean,modifier:Modifier) {
    val image by produceState<android.graphics.Bitmap?>(null,id,client) {
        value = null
        if(id!=null) value=withContext(Dispatchers.IO) {runCatching {client.http.newCall(client.request("/i/$id.jpg?preview=")).execute().use { r -> if(r.isSuccessful) r.body?.byteStream()?.use {BitmapFactory.decodeStream(it,null,BitmapFactory.Options().apply {inSampleSize=2})} else null }}.getOrNull()}
    }
    Box(modifier.background(MaterialTheme.colorScheme.surfaceContainerHigh),contentAlignment=Alignment.Center) {
        image?.let {Image(it.asImageBitmap(),null,Modifier.fillMaxSize(),contentScale=if(fit) ContentScale.Fit else ContentScale.Crop)} ?: Icon(TondoIcons.Layers,null,Modifier.size(40.dp),tint=MaterialTheme.colorScheme.outline)
    }
}
