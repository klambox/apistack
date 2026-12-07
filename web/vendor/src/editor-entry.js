// Entry for the vendored editor bundle (web/vendor/codemirror.js). Rebuild with: npm run build:editor
import { basicSetup } from "codemirror";
import { EditorState, Compartment, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { json, jsonParseLinter } from "@codemirror/lang-json";
import { linter, lintGutter } from "@codemirror/lint";
import { openSearchPanel, closeSearchPanel, search, SearchQuery, setSearchQuery, getSearchQuery, findNext, findPrevious, replaceNext, replaceAll } from "@codemirror/search";
import { undo, redo, undoDepth, redoDepth } from "@codemirror/commands";
import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { tags } from "@lezer/highlight";

window.CM = { basicSetup, EditorState, Compartment, Transaction, EditorView, keymap, json, jsonParseLinter, linter, lintGutter, openSearchPanel, closeSearchPanel, search, SearchQuery, setSearchQuery, getSearchQuery, findNext, findPrevious, replaceNext, replaceAll, undo, redo, undoDepth, redoDepth, HighlightStyle, syntaxHighlighting, syntaxTree, tags };
