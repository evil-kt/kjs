import type { Book as FromFile } from "./Book.kt"
import type { Book as FromVirtual } from "virtual:kotlin"
import * as fromModule from "./Book.kt"
import * as fromReader from "./Reader.kt"
import * as allBooks from "virtual:kotlin"
import { summary } from "./Summary.kt"

declare const fromFile: FromFile
declare const fromVirtual: FromVirtual

export const existing = [fromFile.title, fromVirtual.title, fromModule.current()]
export const control: string = fromFile.pages
export const field: string = fromFile.edition
export const call: string = fromModule.latestEdition(fromVirtual)
export const inferred: string = summary(fromFile)
export const alias: string = fromVirtual.code
export const reader = [fromReader.firstDraft, allBooks.firstDraft]
export const originalCaption: string = fromVirtual.caption
export const callMember: string = fromFile.pretty("Title")
export const property: string = fromModule.category.get()
fromVirtual.status = "reading"
