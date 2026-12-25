import { current, readField, summary, titles } from "virtual:kotlin"

const book = current("海风来信")
const title: string = readField(book).value
const id: number = readField({id: 7}).value
const language: string = summary(title).meta.language
const choices: string[] = Array.from(titles())

// @ts-expect-error Book has no email
book.email
// @ts-expect-error An id must be a number
readField({ id: "7" })
// @ts-expect-error The nested value is a string
const wrong: boolean = summary(title).meta.language

export { title, id, language, choices }
