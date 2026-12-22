// Each of these declarations is queried with the same set of independent inputs.
export declare function matrix_literal<T>(x:T):T extends "a" ? {yes:boolean}:{no:number}
export declare function matrix_literalString<T extends string>(x:T):T extends "a" ? {yes:boolean}:{no:number}
export declare function matrix_one<T extends number>(x:T):T extends 1 ? string:number
export declare function matrix_stringOrNumber<T extends string|number>(x:T): T extends string?string:number
export declare function matrix_objectBranch<T>(x:T):T extends object ? boolean : string
export declare function matrix_inferElement<T>(x:T):T extends readonly (infer U)[] ? {element:U}:{element:T}
export declare function matrix_nullBranch<T>(x:T): T extends null ? string:number
export declare function matrix_nonNullable<T>(x:T): NonNullable<T>
export declare function matrix_readonly<T>(x:T): Readonly<T>
export declare function matrix_wrap<T>(x:T): {a:T;b: T | null}
export declare function matrix_tuple<T>(x:T):[T,T]
export declare function matrix_array<T>(x:T):T[]
export declare function matrix_trueBranch<T>(x:T):T extends true ? string : boolean
export declare function matrix_capitalize<T extends string>(x:T):Capitalize<T>
export declare function matrix_booleanBranch<T>(x:T): T extends boolean ? boolean : never
export declare function matrix_object(x:object):number
export declare function matrix_nonNull(x:{}):string
export declare function matrix_weak(x:{id?:string}):boolean
export declare function matrix_property(x:{label:string|number}):string
export declare function matrix_strings(x:readonly string[]):number
export declare function matrix_pair(x:[string, number]):number
export declare function matrix_nullable(x:string | null):number
export declare function matrix_hasId<T>(x:T): T extends { id:number } ? number:string
export declare function matrix_stringIndex<T>(x:T): T extends {[k:string]:unknown} ? string:number
export declare function matrix_preserve<T extends object>(x:T):{[K in keyof T]:T[K]}
export declare function matrix_partial<T extends object>(x:T):Partial<T>
export declare function matrix_readonlyPick<T extends object>(x:T):Readonly<Pick<T,keyof T>>
export declare function matrix_required<T extends object>(x:T):Required<T>
export declare function matrix_omit<T extends object>(x:T):Omit<T,"name">
export declare function matrix_remap<T extends object>(x:T): { [K in keyof T as K extends string ? Uppercase<K> : never]:T[K] }
export declare function matrix_weakConstraint<T extends {name?:string}>(x:T):T
export declare function matrix_indexed<T extends unknown[]>(x:T): T[number]
export declare function matrix_distribute<T extends string|boolean|number>(x:T): T extends string?"yes": "no"
