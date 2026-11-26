package dev.tscore.hello

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HelloScreen(core: HelloCore) {
  val messages by core.messages.collectAsStateWithLifecycle()
  val connected by core.connected.collectAsStateWithLifecycle()
  val launches by core.launches.collectAsStateWithLifecycle()
  var name by rememberSaveable { mutableStateOf("") }
  var greeting by remember { mutableStateOf<Greeting?>(null) }
  var token by rememberSaveable { mutableStateOf("") }
  var savedToken by remember { mutableStateOf<String?>(null) }
  var text by rememberSaveable { mutableStateOf("") }
  var failure by remember { mutableStateOf<String?>(null) }
  val scope = rememberCoroutineScope()

  fun attempt(work: suspend () -> Unit) {
    scope.launch {
      try {
        work()
        failure = null
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        failure = error.toString()
      }
    }
  }

  fun greet() = attempt { greeting = core.greet(name) }

  fun saveToken() = attempt {
    core.saveToken(token)
    savedToken = core.token()
    token = ""
  }

  fun say() = attempt {
    core.say(text)
    text = ""
  }

  LaunchedEffect(Unit) { attempt { savedToken = core.token() } }

  Scaffold(topBar = { TopAppBar(title = { Text("Hello") }) }) { padding ->
    LazyColumn(contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp), modifier = Modifier.padding(padding)) {
      item {
        Section("Greet") {
          OutlinedTextField(name, { name = it }, label = { Text("Name") }, singleLine = true, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { greet() }), modifier = Modifier.fillMaxWidth())
          Button(::greet) { Text("Greet") }
          greeting?.let { Labeled(it.text, "HTTP ${it.status.toInt()}, ${it.tookMs.toInt()} ms") }
        }
      }
      item {
        Section("SQLite") {
          launches?.let {
            Labeled("Launches", it.count.toInt().toString())
            Labeled("First", DateFormat.getDateTimeInstance().format(Date(it.first.toLong())))
          }
        }
      }
      item {
        Section("Keystore") {
          Labeled("Saved token", savedToken ?: "none")
          OutlinedTextField(token, { token = it }, label = { Text("New token") }, singleLine = true, modifier = Modifier.fillMaxWidth())
          Button(::saveToken) { Text("Save token") }
        }
      }
      item {
        Section("WebSocket") {
          Labeled("Server", if (connected) "connected" else "not connected")
          if (connected) {
            OutlinedTextField(text, { text = it }, label = { Text("Say something") }, singleLine = true, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send), keyboardActions = KeyboardActions(onSend = { say() }), modifier = Modifier.fillMaxWidth())
          } else {
            Button({ attempt { core.connect("ws://localhost:3600") } }) { Text("Connect") }
          }
          for (message in messages) Text(message.text)
        }
      }
      failure?.let {
        item {
          Section("Error") {
            Text(it, color = MaterialTheme.colorScheme.error, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodySmall)
          }
        }
      }
      item {
        OutlinedButton({ attempt { core.fail() } }, colors = ButtonDefaults.outlinedButtonColors(contentColor = MaterialTheme.colorScheme.error)) { Text("Throw in TypeScript") }
      }
    }
  }
}

@Composable
private fun Section(title: String, content: @Composable () -> Unit) {
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Text(title, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
    Card(Modifier.fillMaxWidth()) {
      Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) { content() }
    }
  }
}

@Composable
private fun Labeled(label: String, value: String) {
  Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
    Text(label)
    Text(value, color = MaterialTheme.colorScheme.onSurfaceVariant)
  }
}

@Preview(showBackground = true)
@Composable
private fun HelloPreview() {
  MaterialTheme { HelloScreen(HelloCore.preview()) }
}
