package dev.kjs.kmr

/** Link the transitive runtime helpers referenced by this module. Helper
 * definitions start at column zero and dependencies all use the __ prefix. */
internal object Runtime {
    private fun endOfName(chars: CharArray, from: Int): Int {
        var i = from
        while (i < chars.size && (chars[i].isLetterOrDigit() || chars[i] == '_')) i++
        return i
    }

    private val definitions = index(source())

    private fun index(code: String): Map<String, String> {
        val starts = mutableListOf<Int>()
        val names = mutableListOf<String>()
        val chars = code.toCharArray()
        var start = 0
        while (start < code.length) {
            val end = code.indexOf('\n', start)
            val line = code.substring(start, if (end == -1) code.length else end)
            if (line.startsWith("function __") || line.startsWith("class __") || line.startsWith("const __")) {
                val offset = start + line.indexOf("__")
                names.add(code.substring(offset, endOfName(chars, offset)))
                starts.add(start)
            }
            if (end == -1) break
            start = end + 1
        }
        starts.add(code.length)
        val definitions = linkedMapOf<String, String>()
        for ((i, name) in names.withIndex()) {
            definitions[name] = code.substring(starts[i], starts[i + 1]).trimEnd()
        }
        return definitions
    }

    fun link(code: List<String>): String {
        val selected = mutableSetOf<String>()
        fun include(s: String) {
            val chars = s.toCharArray()
            var i = 0
            while (true) {
                val start = s.indexOf("__", i)
                if (start == -1) break
                i = endOfName(chars, start + 2)
                val key = s.substring(start, i)
                if (selected.add(key)) definitions[key]?.let(::include)
            }
        }
        code.forEach(::include)
        return definitions.filterKeys { it in selected }.values.joinToString("\n")
    }

    private fun source(): String = """
const __secondary = Symbol("secondary constructor");
function __fail(message) { throw new Error(String(message)); }
const __delegates = {
  notNull() {
    let value;
    return {
      getValue(receiver, property) {
        if (value == null) __fail("Property " + property.name + " should be initialized before get.");
        return value;
      },
      setValue(receiver, property, next) { value=next; }
    };
  }
};
function __lateinit(value,name) {
  if (value == null) __fail("lateinit property " + name + " has not been initialized");
  return value;
}
function __check(x, lazy, fallback) { if (!x) __fail(lazy ? lazy() : fallback); }
function __dynamicBinary(x, name, y) {
  const method = x[name];
  if (typeof method === "function") return method.call(x,y);
  switch (name) {
    case "plus": return x + y;
    case "minus": return x - y;
    case "times": return x * y;
    case "div": return x / y;
    case "rem": return x % y;
    default: return __fail("Unsupported dynamic operation");
  }
}
function __notNull(x, lazy) { return x != null ? x : __fail(lazy ? lazy() : "Required value was null."); }
function __let(x, f) { return f(x); }
function __also(x, f) { f(x); return x; }
function __take(x, f, whenTrue) { return f(x) === whenTrue ? x : null; }
function __repeat(n, f) { if (n < 0) __fail("Negative count"); for (let i=0; i<n; i++) f(i); }
function __div(a, b) { return b === 0 ? __fail("Division by zero") : (a / b) | 0; }
function __rem(a, b) { return b === 0 ? __fail("Division by zero") : a % b; }
function __int(x) { if (typeof x==="bigint") return Number(BigInt.asIntN(32,x)); return x > 2147483647 ? 2147483647 : x < -2147483648 ? -2147483648 : x | 0; }
function __compare(a, b) { return a === b ? 0 : a == null ? -1 : b == null ? 1 : a < b ? -1 : 1; }
function __str(x) {
  if (x === undefined) return "kotlin.Unit";
  if (x instanceof Map) return "{" + Array.from(x, ([k,v])=>__str(k)+"="+__str(v)).join(", ") + "}";
  if (x instanceof Set) return __str(Array.from(x));
  if (Array.isArray(x)) return "[" + x.map(__str).join(", ") + "]";
  return String(x);
}
function __eq(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (a.__equals) return a.__equals(b);
  if (__arrays.has(a) || __arrays.has(b)) return false;
  if (a instanceof Map && b instanceof Map)
    return a.size===b.size && Array.from(a).every(([k,v])=>b.has(k) && __eq(v,b.get(k)));
  if (a instanceof Set && b instanceof Set)
    return a.size===b.size && Array.from(a).every(v=>b.has(v));
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v,i) => __eq(v,b[i]));
}
function __contentsEqual(a,b) {
  return a===b || a!=null && b!=null && a.length===b.length && a.every((v,i)=>__eq(v,b[i]));
}
function __contentHash(a) {
  return a==null ? 0 : a.reduce((h,v)=>(Math.imul(h,31)+__hash(v))|0,1);
}
function __hash(x) {
  if (x == null) return 0;
  if (x.__hash) return x.__hash();
  if (typeof x === "number") return x | 0;
  if (typeof x === "boolean") return x ? 1231 : 1237;
  if (typeof x === "bigint") return Number(BigInt.asIntN(32, x ^ (x >> 32n)));
  if (x instanceof Map) return Array.from(x).reduce((h,[k,v])=>(h+(__hash(k)^__hash(v)))|0,0);
  if (x instanceof Set) return Array.from(x).reduce((h,v)=>(h+__hash(v))|0,0);
  if (Array.isArray(x)) return x.reduce((h, v) => (Math.imul(h, 31) + __hash(v))|0, 1);
  const s=String(x);
  let h=0;
  for (let i=0; i<s.length; i++) h=(Math.imul(h,31) + s.charCodeAt(i))|0;
  return h;
}
function __array(size, init) { return __markArray(Array.from(new Array(size), (_, i) => init(i))); }
function __primitive(kind, source, init) {
  const type = {
    "kotlin.IntArray": Int32Array, "kotlin.ShortArray": Int16Array, "kotlin.ByteArray": Int8Array,
    "kotlin.LongArray": BigInt64Array, "kotlin.FloatArray": Float32Array, "kotlin.DoubleArray": Float64Array
  }[kind];
  let xs;
  if (type) xs = new type(source);
  else {
    xs = typeof source === "number" ? new Array(source).fill(kind === "kotlin.CharArray" ? "\0" : false) : Array.from(source);
    Object.defineProperty(xs, "__kind", { value: kind });
  }
  if (init) for (let i=0; i<xs.length; i++) xs[i] = init(i);
  return __markArray(xs);
}
function __copyOf(xs, n) {
  const result=xs.__kind ? __primitive(xs.__kind,n) : new xs.constructor(n);
  for (let i=0; i<Math.min(xs.length,n); i++) result[i]=xs[i];
  return __markArray(result);
}
function __copyInto(src,dest,at=0,start=0,end=src.length) {
  if (start<0 || end>src.length || start>end || at<0 || at+end-start>dest.length) __fail("Invalid copy range");
  const data=src===dest ? src.slice(start,end) : src;
  for (let i=0;i<end-start;i++) dest[at+i]=data[src===dest ? i : i+start];
  return dest;
}
function __copyRange(xs, start, end) {
  if (start<0 || start>end || end>xs.length) __fail("Invalid array range");
  const result=xs.slice(start,end);
  return xs.__kind ? __primitive(xs.__kind,result) : __markArray(result);
}
function __decode(bytes, start=0, end=bytes.length, strict=false) {
  if (start<0 || end>bytes.length || start>end) __fail("Invalid byte range");
  return new TextDecoder("utf-8", {fatal:strict, ignoreBOM:true}).decode(bytes.subarray(start,end));
}
const __builtins = new Map();
function __builtinClass(name) {
  if (!__builtins.has(name)) __builtins.set(name, Object.freeze({__kotlinName:name}));
  return __builtins.get(name);
}
function __classOf(x, type) {
  if (typeof x==="string") return __builtinClass(type==="kotlin.Char" ? type : "kotlin.String");
  if (typeof x==="bigint") return __builtinClass("kotlin.Long");
  if (typeof x==="number") return __builtinClass(["kotlin.Int","kotlin.Byte","kotlin.Short","kotlin.Float"].includes(type) ? type : "kotlin.Double");
  if (typeof x==="boolean") return __builtinClass("kotlin.Boolean");
  return x?.constructor ?? __builtinClass(type);
}
function __generate(seed, next) {
  return __sequence(function*() { for (let x=seed; x!=null; x=next(x)) yield x; });
}
const __lazyModes = Object.fromEntries(["SYNCHRONIZED","PUBLICATION","NONE"].map((name,ordinal)=>[name,{name,ordinal,toString:()=>name}]));
function __lazyValue(...args) {
  let init=args.at(-1), value;
  return {
    get value() {
      if (init) { value=init(); init=null; }
      return value;
    },
    isInitialized() { return !init; },
    toString() { return init ? "Lazy value not initialized yet." : __str(value); }
  };
}
function __chars(first,last) {
  return {first,last,*[Symbol.iterator]() {
    for(let i=first.charCodeAt(0); i<=last.charCodeAt(0); i++) yield String.fromCharCode(i);
  }};
}
function __range(first, end, inclusive, step=typeof first==="bigint" ? 1n : 1) {
  const last = inclusive ? end : end - 1;
  return { first, last, step, *[Symbol.iterator]() {
    for (let i=first; step>0 ? i<=last : i>=last; i+=step) yield i;
  } };
}
function __iterator(xs) {
  const iterator = xs[Symbol.iterator]();
  let row;
  return {
    hasNext() { return !(row ??= iterator.next()).done; },
    next() { if (!this.hasNext()) __fail("Iterator exhausted"); const v=row.value; row=null; return v; }
  };
}
function __persistent(op,src,key,value) {
  const next = src instanceof Map ? new __Map(src) : src instanceof Set ? new __Set(src) : Array.from(src);
  if (op==="putting") next.set(key,value);
  else if (op==="adding") __add(next,key);
  else __discard(next,key);
  return next;
}
function __mapEntries(map) {
  return Array.from(map,([key,value])=>{
    const pair=[key,value];
    Object.defineProperty(pair,"setValue",{value(next) {
      const old=map.get(key);
      map.set(key,next);
      pair[1]=next;
      return old;
    }});
    return pair;
  });
}
function __putAll(target, entries) {
  for (const [k,v] of entries) target.set(k,v);
}
function __copyMap(op, map, target, f) {
  for (const pair of map) {
    if (op==="mapValuesTo") target.set(pair[0],f(pair));
    else if (op==="mapKeysTo") target.set(f(pair),pair[1]);
    else if (f(pair)) target.set(pair[0],pair[1]);
  }
  return target;
}
class __AbstractMap {
  get size() { return __size(this.entries); }
  get(key) { for (const entry of this.entries) if (__eq(entry[0],key)) return entry[1]; return null; }
  has(key) { for (const entry of this.entries) if (__eq(entry[0],key)) return true; return false; }
  *keys() { for(const [key] of this.entries) yield key; }
  *values() { for(const [,value] of this.entries) yield value; }
  [Symbol.iterator]() { return this.entries[Symbol.iterator](); }
}
function __step(range, n) {
  if (n<=0) __fail("Step must be positive");
  return __range(range.first,range.last,true,range.step<0 ? -n : n);
}
function __retain(xs, items, keep) {
  xs=xs.__delegateList ?? xs;
  const selected=items===xs ? Array.from(xs) : items;
  let changed=false;
  for(let i=xs.length-1;i>=0;i--) {
    if (__contains(selected,xs[i])!==keep) { xs.splice(i,1); changed=true; }
  }
  return changed;
}
function __partition(xs, predicate) {
  const result=[[],[]];
  for (const x of xs) result[predicate(x)?0:1].push(x);
  return result;
}
function __sumOf(xs,f) {
  let total=0;
  for (const x of xs) total=(total+f(x))|0;
  return total;
}
function __indexWhere(xs, predicate) {
  let i=0;
  for (const x of xs) { if (predicate(x)) return i; i++; }
  return -1;
}
function __intersect(xs,ys) {
  const inRight = new __Set(ys), result = new __Set();
  for (const x of xs) if (inRight.has(x)) result.add(x);
  return result;
}
function __reduce(xs,op) {
  let seen=false,value=null;
  for (const x of xs) { value=seen ? op(value,x) : x; seen=true; }
  return value;
}
function __best(xs,compare) {
  let found=false,result=null;
  for(const x of xs) if (!found || compare(x,result)>0) { result=x; found=true; }
  return result;
}
function __minBy(xs,key) { return __best(xs,(x,y)=>__compare(key(y),key(x))); }
function __joinTo(xs,target,...args) { target.append(__join(xs,...args)); return target; }
function __takeLast(xs,n) {
  if (n<0) __fail("Negative count");
  const all=Array.from(xs);
  return all.slice(Math.max(0,all.length-n));
}
function __trim(text,side,chars) {
  const test=typeof chars==="function" ? chars : chars?.length ? c=>chars.includes(c) : __whitespace;
  let start=0,end=text.length;
  if (side!=="trimEnd") while (start<end && test(text[start])) start++;
  if (side!=="trimStart") while (end>start && test(text[end-1])) end--;
  return text.slice(start,end);
}
function __split(text,delimiters,ignoreCase=false,limit=0) {
  if (limit<0) __fail("Negative limit");
  const list=Array.isArray(delimiters)?delimiters:[delimiters], result=[];
  let start=0, pos=0;
  while(pos<=text.length && (!limit||result.length+1<limit)) {
    const sep=list.find(d=>__region(text,pos,d,0,d.length,ignoreCase));
    if(sep===undefined) { pos++; continue; }
    result.push(text.slice(start,pos));
    start=pos+sep.length;
    pos=start + (sep.length===0 ? 1 : 0);
  }
  result.push(text.slice(start));
  return result;
}
function __pad(text,n,pad=" ") { if(n<0) __fail("Negative width"); return text.padStart(n,pad); }
function __escapePattern(s) { return s.replace(/[.*+?^$\{\}()|[\]\\]/g,"\\$&"); }
function __matchResult(m) {
  if (m==null) return null;
  return {value:m[0],groupValues:Array.from(m,x=>x??""),range:__range(m.index,m.index+m[0].length,false)};
}
function __regexReplace(regex,text,f) {
  let out="",pos=0;
  for(const match of regex.findAll(text)) {
    out+=text.slice(pos,match.range.first)+f(match);
    pos=match.range.last+1;
  }
  return out + text.slice(pos);
}
function __replaceIndent(s,prefix="") { return __trimIndent(s).split("\n").map(l=>prefix+l).join("\n"); }
function __initialized(value) { return { value, isInitialized:()=>true, toString:()=>__str(value) }; }
function __integral(text,radix=10,bits=32,unsigned=false,nullable=false) {
  if (radix<2 || radix>36) __fail("Invalid radix: " + radix);
  const invalid=()=>nullable ? null : __fail("Invalid integer: " + text);
  const negative = text[0]==="-";
  if (negative && unsigned) return invalid();
  let i=(negative || text[0]==="+") ? 1 : 0;
  if (i===text.length) return invalid();
  const limit = (1n << BigInt(unsigned ? bits : bits-1)) - (negative ? 0n : 1n);
  const base=BigInt(radix);
  let value=0n;
  for (;i<text.length;i++) {
    const c=text.charCodeAt(i);
    const digit = c>=48 && c<=57 ? c-48 : (c|32)>=97 && (c|32)<=122 ? (c|32)-87 : 36;
    if (digit>=radix) return invalid();
    value=value*base+BigInt(digit);
    if (value>limit) return invalid();
  }
  if (negative) value=-value;
  return bits===64 ? value : Number(value);
}
function __floating(s) {
  const clean=s.trim(), n=Number(clean);
  if (!clean || Number.isNaN(n) && !/^[+-]?NaN$/.test(clean)) __fail("Invalid floating point number: " + s);
  return n;
}
function __regex(pattern) {
  const mode=/^\(\?([ims]+)\)/.exec(pattern);
  const source=mode ? pattern.slice(mode[0].length) : pattern;
  const flags=mode?.[1] ?? "";
  const rx=new RegExp(source,flags);
  return {
    matches(s) { const match=rx.exec(s); return match!==null && match.index===0 && match[0].length===s.length; },
    containsMatchIn(s) { return rx.test(s); },
    find(s,from=0) {
      const search=new RegExp(source,flags+"g");
      search.lastIndex=from;
      return __matchResult(search.exec(s));
    },
    findAll(s,from=0) {
      return __sequence(function*() {
        const search=new RegExp(source,flags+"g");
        search.lastIndex=from;
        for (const match of s.matchAll(search)) yield __matchResult(match);
      });
    }
  };
}
function __removeSurrounding(text,prefix,suffix=prefix) {
  if (prefix.length+suffix.length>text.length || !text.startsWith(prefix) || !text.endsWith(suffix)) return text;
  return text.slice(prefix.length,text.length-suffix.length);
}
function __replaceFirst(text,old,value,ignoreCase=false) {
  const i=__index(text,old,0,ignoreCase);
  return i<0 ? text : text.slice(0,i)+value+text.slice(i+old.length);
}
function __listIndex(xs,value,backwards) {
  xs=xs.__delegateList ?? xs;
  const len=__size(xs);
  for (let i=0;i<len;i++) {
    const j=backwards?len-i-1:i;
    if (__eq(__at(xs,j),value)) return j;
  }
  return -1;
}
function __listIterator(xs,i=0) {
  xs=xs.__delegateList ?? xs;
  if (i<0 || i>__size(xs)) __fail("Index out of bounds: "+i);
  let last=-1;
  return {
    hasNext() { return i<__size(xs); },
    hasPrevious() { return i>0; },
    nextIndex() { return i; },
    previousIndex() { return i-1; },
    next() { if (!this.hasNext()) __fail("Iterator exhausted"); return __at(xs,last=i++); },
    previous() { if (!this.hasPrevious()) __fail("Iterator exhausted"); return __at(xs,last=--i); },
    set(x) { if (last<0) __fail("Iterator has no current element"); __set(xs,last,x); },
    add(x) { xs.splice(i++,0,x); last=-1; },
    remove() {
      if (last<0) __fail("Iterator has no current element");
      __removeAt(xs,last);
      if (last<i) i--;
      last=-1;
    }
  };
}
function __lastIndex(text, search, start=text.length-1, ignoreCase=false) {
  if (start<0) return -1;
  return ignoreCase ? text.toLowerCase().lastIndexOf(search.toLowerCase(),start) : text.lastIndexOf(search,start);
}
function __region(s,start,t,other,n,ignoreCase=false) {
  if (start<0 || other<0 || start+n>s.length || other+n>t.length) return false;
  const a=s.slice(start,start+n),b=t.slice(other,other+n);
  return ignoreCase ? a.toLowerCase()===b.toLowerCase() : a===b;
}
function __index(text, search, start=0, ignoreCase=false) {
  return ignoreCase ? text.toLowerCase().indexOf(search.toLowerCase(),start) : text.indexOf(search,start);
}
function __whitespace(c) { return /[\p{Z}\u0009-\u000d\u001c-\u001f]/u.test(c); }
function __surrogate(c,start) { const n=c.charCodeAt(0); return n>=start && n<start+0x400; }
const __limits = {
  "kotlin.Int": {MIN_VALUE:-2147483648,MAX_VALUE:2147483647},
  "kotlin.Byte": {MIN_VALUE:-128,MAX_VALUE:127},
  "kotlin.Short": {MIN_VALUE:-32768,MAX_VALUE:32767},
  "kotlin.Long": {MIN_VALUE:-9223372036854775808n,MAX_VALUE:9223372036854775807n},
  "kotlin.Float": {MIN_VALUE:2**-149,MAX_VALUE:3.4028234663852886e38},
  "kotlin.Double": {MIN_VALUE:Number.MIN_VALUE,MAX_VALUE:Number.MAX_VALUE},
  "kotlin.UInt": {MIN_VALUE:0,MAX_VALUE:4294967295},
  "kotlin.UByte": {MIN_VALUE:0,MAX_VALUE:255},
  "kotlin.UShort": {MIN_VALUE:0,MAX_VALUE:65535},
  "kotlin.ULong": {MIN_VALUE:0n,MAX_VALUE:18446744073709551615n},
  "kotlin.Char": {MIN_VALUE:"\u0000",MAX_VALUE:"\uffff",MIN_HIGH_SURROGATE:"\ud800",MAX_HIGH_SURROGATE:"\udbff",
    MIN_LOW_SURROGATE:"\udc00",MAX_LOW_SURROGATE:"\udfff"}
};
function __upperChar(c) { const upper=c.toUpperCase(); return upper.length===1 ? upper : c; }
function __letterOrDigit(c) { return /[\p{L}\p{Nd}]/u.test(c); }
function __prepend(text, prefix="    ") {
  return text.split(/\r\n?|\n/).map(s=>s.trim() ? prefix+s : s.length<prefix.length ? prefix : s).join("\n");
}
function __trimIndent(text) {
  const lines=text.split(/\r\n?|\n/);
  const nonblank=lines.filter(l=>l.trim());
  const n=nonblank.length ? Math.min(...nonblank.map(l=>l.length-l.trimStart().length)) : 0;
  if (lines.length && !lines[0].trim()) lines.shift();
  if (lines.length && !lines.at(-1).trim()) lines.pop();
  return lines.map(l=>l.slice(n)).join("\n");
}
function __match(op, value, other, ignoreCase = false) {
  return ignoreCase ? value.toLowerCase()[op](other.toLowerCase()) : value[op](other);
}
function __replace(text, old, value, ignoreCase=false) {
  if (!ignoreCase || !old.length) return text.replaceAll(old, () => value);
  const key = old.toLowerCase();
  let result = "", start = 0;
  for (let i=0; i<=text.length-old.length;) {
    if (text.slice(i,i+old.length).toLowerCase() !== key) { i++; continue; }
    result += text.slice(start,i) + value;
    start = i += old.length;
  }
  return result + text.slice(start);
}
function __substring(last, after, s, delimiter, fallback=s) {
  const i=last ? s.lastIndexOf(delimiter) : s.indexOf(delimiter);
  return i<0 ? fallback : after ? s.substring(i+delimiter.length) : s.substring(0,i);
}
function __charEach(s, action) {
  for (let i=0; i<s.length; i++) action(i, s[i]);
}
function __builder(build) {
  const target = __stringBuilder();
  build(target);
  return target.text;
}
function __stringBuilder(capacity=16) {
  if (capacity<0) __fail("Negative capacity");
  return {
    text:"",
    append(value, start, end) {
      const s = __str(value);
      this.text += start === undefined ? s : s.slice(start, end);
      return this;
    },
    clear() { this.text=""; return this; },
    get length() { return this.text.length; },
    toString() { return this.text; }
  };
}
const __arrays = new WeakSet();
function __markArray(items) { __arrays.add(items); return items; }

// Kotlin data-class keys have structural equality. Keep insertion order and
// use JS Map/Set fast paths for primitives and identical object references.
const __keyIndex = new WeakMap();
function __key(container, key, op=0) {
  if (key === null || typeof key !== "object") return key;
  if (!key.__equals && !Array.isArray(key) && !(key instanceof Set) && !(key instanceof Map)) return key;
  const base=container instanceof Map ? Map.prototype : Set.prototype;
  if (op>=0 && base.has.call(container,key)) return key;
  // Hash only Kotlin values which supply both halves of the equality
  // contract. Collision buckets preserve the original insertion key.
  if (key.__equals && key.__hash) {
    const hash=key.__hash();
    let index=__keyIndex.get(container);
    if (!index) {
      if (op!==1) return key;
      __keyIndex.set(container,index=new Map());
    }
    let bucket=index.get(hash);
    if (bucket) {
      for (let i=0;i<bucket.length;i++) {
        const existing=bucket[i];
        if (!__eq(existing,key)) continue;
        if (op<0) {
          bucket.splice(i,1);
          if (!bucket.length) index.delete(hash);
        }
        return existing;
      }
    }
    if (op===1) {
      if (!bucket) index.set(hash,bucket=[]);
      bucket.push(key);
    }
    return key;
  }
  for (const existing of container.keys()) if (__eq(existing,key)) return existing;
  return key;
}
class __Map extends Map {
  constructor(arg) { super(typeof arg==="number" ? undefined : arg); }
  has(k) { return super.has(__key(this,k)); }
  get(k) { return super.get(__key(this,k)); }
  set(k,v) { return super.set(__key(this,k,1),v); }
  delete(k) { return super.delete(__key(this,k,-1)); }
  clear() { __keyIndex.delete(this); super.clear(); }
}
class __Set extends Set {
  has(k) { return super.has(__key(this,k)); }
  add(k) { return super.add(__key(this,k,1)); }
  delete(k) { return super.delete(__key(this,k,-1)); }
  clear() { __keyIndex.delete(this); super.clear(); }
}
function __value(map, key) {
  if (!map.has(key)) __fail("Missing key: " + __str(key));
  return map.get(key);
}
function __getOrPut(map, key, produce) {
  const present = map.get(key);
  if (present != null) return present;
  const value = produce();
  map.set(key, value);
  return value;
}
function __put(map,key,value) {
  const old=map.has(key) ? map.get(key) : null;
  map.set(key,value);
  return old;
}
function __remove(map,key) {
  const old=map.has(key) ? map.get(key) : null;
  map.delete(key);
  return old;
}
function __size(xs) { return xs.size ?? xs.length; }
function __contains(xs,x) {
  if (xs.has) return xs.has(x);
  if (xs.contains) return xs.contains(x);
  for (const item of xs) if (__eq(item,x)) return true;
  return false;
}
class __AbstractList {
  get length() { return this.size; }
  *[Symbol.iterator]() { for(let i=0;i<this.size;i++) yield this.get(i); }
}
function __reverseView(xs) {
  return new class extends __AbstractList {
    get size() { return __size(xs); }
    get(i) { return __at(xs,this.size-1-i); }
  }();
}
function __removeAt(xs,i) {
  xs=xs.__delegateList ?? xs;
  if (i<0 || i>=xs.length) __fail("Index out of bounds: "+i);
  return xs.splice(i,1)[0];
}
function __at(xs,i) {
  xs=xs.__delegateList ?? xs;
  if (xs instanceof __AbstractList || typeof xs.get === "function") return xs.get(i);
  if (i < 0 || i >= xs.length) __fail("Index out of bounds: " + i);
  return xs[i];
}
function __set(xs,i,x) {
  xs=xs.__delegateList ?? xs;
  const old=__at(xs,i);
  xs[i]=x;
  return old;
}
function __discard(xs,x) {
  xs=xs.__delegateList ?? xs;
  if (xs.delete) return xs.delete(x);
  const i=xs.findIndex(it=>__eq(x,it));
  if (i < 0) return false;
  xs.splice(i,1);
  return true;
}
function __add(xs,x,element) {
  xs=xs.__delegateList ?? xs;
  if (arguments.length===3) {
    if (x<0 || x>xs.length) __fail("Index out of bounds: "+x);
    xs.splice(x,0,element);
    return;
  }
  if (xs.add) { const size=xs.size; xs.add(x); return xs.size !== size; }
  xs.push(x);
  return true;
}
function __clear(xs) {
  xs=xs.__delegateList ?? xs; if (xs.clear) xs.clear(); else xs.length=0; }
function __pop(xs,last) {
  xs=xs.__delegateList ?? xs;
  if (!xs.length) __fail("Empty collection");
  return last ? xs.pop() : xs.shift();
}
function __addAll(xs,ys,items) {
  xs=xs.__delegateList ?? xs;
  if (items !== undefined) {
    if (ys<0 || ys>xs.length) __fail("Index out of bounds: "+ys);
    const inserted=Array.from(items);
    xs.splice(ys,0,...inserted);
    return inserted.length!==0;
  }
  const n=__size(xs);
  for (const y of xs===ys ? Array.from(ys) : ys) __add(xs,y);
  return __size(xs)!==n;
}
function __collect(xs, target) { __addAll(target,xs); return target; }
function __minus(xs,ys,many,set) {
  const removed = many ? new __Set(ys) : null;
  const result=[];
  let found=false;
  for (const x of xs) {
    if (many ? removed.has(x) : (!found || set) && __eq(x,ys)) { found=true; continue; }
    result.push(x);
  }
  return result;
}
function __each(xs, f, indexed=false) {
  let i=0;
  for (const x of xs) { if (indexed) f(i++,x); else f(x); }
}
function __concatSequence(left,right) {
  return __sequence(function*() { yield* left; yield* right; });
}
function __sequence(block) {
  return { [Symbol.iterator]() { return block({}); } };
}
function __lazy(op,xs,f) {
  return __sequence(function*() {
    const seen=op.startsWith("distinct") ? new __Set() : null;
    let index=0;
    for (const x of xs) {
      switch (op) {
        case "map": yield f(x); break;
        case "mapIndexed": yield f(index,x); break;
        case "mapIndexedNotNull": { const v=f(index,x); if (v!=null) yield v; break; }
        case "mapNotNull": { const v=f(x); if (v!=null) yield v; break; }
        case "flatMap": yield* f(x); break;
        case "flatMapIndexed": yield* f(index,x); break;
        case "flatten": yield* x; break;
        case "filter": if (f(x)) yield x; break;
        case "filterNot": if (!f(x)) yield x; break;
        case "withIndex": yield [index,x]; break;
        case "distinct": case "distinctBy": {
          const key=op==="distinct" ? x : f(x);
          if (!seen.has(key)) { seen.add(key); yield x; }
          break;
        }
        default: __fail("Unknown sequence operation: " + op);
      }
      index++;
    }
  });
}
function __transform(op,xs,f) {
  if (op==="onEach") { __each(xs,f); return xs; }
  return Array.from(__lazy(op,xs,f));
}
function __query(op,xs,f) {
  let count=0, result=null;
  for (const x of xs) {
    if (op==="firstNotNullOfOrNull") { const value=f(x); if (value!=null) return value; continue; }
    if (f && !f(x)) { if (op==="all") return false; continue; }
    if (op==="any") return true;
    if (op==="none") return false;
    if (op==="first" || op==="firstOrNull" || op==="find") return x;
    if (++count>1) {
      if (op==="singleOrNull") return null;
      if (op==="single") __fail("More than one element");
    }
    result=x;
  }
  if (op==="all" || op==="none") return true;
  if (op==="any") return false;
  if (op==="count") return count;
  if (count===0 && ["first","last","single"].includes(op)) __fail("No matching element");
  return result;
}
function __zip(xs,ys) {
  const result=[], it=ys[Symbol.iterator]();
  for (const x of xs) {
    const y=it.next();
    if (y.done) break;
    result.push([x,y.value]);
  }
  return result;
}
function __fold(xs,value,f) { for (const x of xs) value=f(value,x); return value; }
function __associate(op,xs,key,value) {
  const result=new __Map();
  for (const x of xs) {
    if (op==="associate") { const pair=key(x); result.set(pair[0],pair[1]); }
    else if (op==="associateWith") result.set(x,key(x));
    else if (op==="mapValues") result.set(x[0],key(x));
    else if (op==="mapKeys") result.set(key(x),x[1]);
    else if (op==="filterValues") { if (key(x[1])) result.set(x[0],x[1]); }
    else if (op==="filterKeys") { if (key(x[0])) result.set(x[0],x[1]); }
    else {
      const k=key(x), v=value ? value(x) : x;
      if (op==="groupBy") __getOrPut(result,k,()=>[]).push(v);
      else result.set(k,v);
    }
  }
  return result;
}
function __join(xs,sep=", ",prefix="",postfix="",limit=-1,truncated="...",transform=null) {
  const parts=[];
  for (const x of xs) {
    if (limit>=0 && parts.length>=limit) { parts.push(truncated); break; }
    parts.push(__str(transform ? transform(x) : x));
  }
  return prefix+parts.join(sep)+postfix;
}
function __drop(xs,n) {
  if (n<0) __fail("Negative count");
  return Array.from(xs).slice(n);
}
function __slice(xs,n,drop) {
  if (n<0) __fail("Negative count");
  const a=Array.from(xs);
  return a.slice(0,drop ? Math.max(0,a.length-n) : n);
}
function __sortBy(xs,key,direction) {
  return Array.from(xs).sort((a,b)=>direction*__compare(key(a),key(b)));
}
function __compareBy(keys) {
  return (a,b) => {
    for (const f of keys) { const cmp=__compare(f(a),f(b)); if (cmp) return cmp; }
    return 0;
  };
}
function __search(xs,key,low=0,end=xs.length,selector=x=>x) {
  if (low<0 || low>end || end>xs.length) __fail("Invalid search range");
  let high=end-1;
  while (low<=high) {
    const mid=(low+high)>>>1, cmp=__compare(selector(xs[mid]),key);
    if (cmp<0) low=mid+1;
    else if (cmp>0) high=mid-1;
    else return mid;
  }
  return -low-1;
}
function __property(name, get, set, bound) {
  const fn = bound.length ? get.bind(null, ...bound) : get;
  Object.defineProperty(fn, "name", {value:name, configurable:true});
  fn.get = fn;
  if (set) fn.set = bound.length ? set.bind(null, ...bound) : set;
  return fn;
}
function __sam(type,slot,fn) {
  const result=Object.create(type.prototype);
  result[slot]=fn;
  return result;
}
""".trimIndent()
}
