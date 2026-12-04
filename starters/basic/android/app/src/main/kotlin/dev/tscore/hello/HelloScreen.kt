package dev.tscore.hello

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ListItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HelloScreen(core: HelloCore) {
  val notes by core.notes.collectAsStateWithLifecycle()
  var title by rememberSaveable { mutableStateOf("") }
  val scope = rememberCoroutineScope()

  fun add() = scope.launch {
    core.addNote(title)
    title = ""
  }

  Scaffold(topBar = { TopAppBar(title = { Text("Notes") }) }) { padding ->
    LazyColumn(Modifier.padding(padding)) {
      item {
        OutlinedTextField(title, { title = it }, label = { Text("New note") }, singleLine = true, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { add() }), modifier = Modifier.fillMaxWidth().padding(16.dp))
      }
      items(notes, key = { it.id }) { ListItem(headlineContent = { Text(it.title) }) }
    }
  }
}

@Preview(showBackground = true)
@Composable
private fun HelloPreview() {
  HelloScreen(HelloCore.preview())
}
