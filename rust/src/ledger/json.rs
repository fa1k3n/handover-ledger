// The one way howl reads JSON it did not write, as `src/ledger/json.ts`: a line of a ledger, a file of the inbox, the body of a request (#139).
// @code_class evidence
use serde::Deserialize;
use serde_json::{Number, Value};
use std::collections::HashSet;
use std::fmt;

/// The deepest nesting of arrays and objects that is read. The same in both versions of howl.
pub const MAX_DEPTH: usize = 128;

/// Why a text was not read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JsonError {
    /// It is not JSON.
    NotJson,
    /// Arrays and objects inside each other more than `MAX_DEPTH` deep.
    TooDeep,
    /// A `\u` escape of half a surrogate pair stands alone: JSON.parse reads it, but no fixed form can hold it.
    LoneSurrogate,
    /// A member named twice in one object (#209): the name, as a fault shows it, quoted.
    Repeated(String),
}

impl fmt::Display for JsonError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            JsonError::NotJson => f.write_str("not JSON"),
            JsonError::TooDeep => {
                write!(f, "not JSON: nested more than {MAX_DEPTH} deep")
            }
            JsonError::LoneSurrogate => {
                f.write_str("a string with a lone surrogate has no fixed form")
            }
            JsonError::Repeated(name) => write!(f, "not JSON: the member {name} is named twice"),
        }
    }
}

impl std::error::Error for JsonError {}

/// Reads JSON as JSON.parse does: every number an f64. A member named twice in one object is refused (#209), for
/// JSON.parse and serde_json alike keep only its last value, while the bytes hold both.
///
/// First counts how deep it is nested without reading it, as the TypeScript does: brackets inside a string do not count.
/// A text JSON.parse would not read is `not JSON`, a lone surrogate in it or not; then one that names a member twice is
/// `not JSON: the member <name> is named twice`, also where a number in it is beyond a double (209.review.q1); then one
/// with such a number is `not JSON`; then one whose strings hold a lone surrogate is refused with the words of the fixed
/// form.
pub fn parse_json(text: &str) -> Result<Value, JsonError> {
    let lone = scan(text.as_bytes())?;
    if lone.is_empty() {
        let value = read_or_repeated(text, text.as_bytes())?;
        repeated(text.as_bytes())?;
        return Ok(value);
    }
    // Read it again with U+FFFD in place of each lone half, to learn whether JSON.parse would have read it.
    let mut patched = text.as_bytes().to_vec();
    for at in lone {
        patched[at..at + 4].copy_from_slice(b"fffd");
    }
    let patched = String::from_utf8(patched).expect("only hex digits were replaced");
    read_or_repeated(&patched, text.as_bytes())?;
    repeated(text.as_bytes())?;
    Err(JsonError::LoneSurrogate)
}

/// `read`, but where serde_json refuses a text only for a number beyond a double, which JSON.parse reads as Infinity, a
/// member named twice in `bytes` is named first, as the TypeScript names it (209.review.q1).
fn read_or_repeated(text: &str, bytes: &[u8]) -> Result<Value, JsonError> {
    let refused = match read(text) {
        Ok(value) => return Ok(value),
        Err(refused) => refused,
    };
    // serde_json skips a value it ignores without checking the range of its numbers, and checks all else as it reads.
    let mut de = serde_json::Deserializer::from_str(text);
    de.disable_recursion_limit();
    if serde::de::IgnoredAny::deserialize(&mut de).is_ok() && de.end().is_ok() {
        repeated(bytes)?;
    }
    Err(refused)
}

/// Refuses a text that JSON.parse reads when it names a member twice in one object, as `repeatedMember` does: the first
/// repeat met reading the text from its start, the name whose second use comes first. Two names are the same once their
/// escapes are read, compared as UTF-16 units, as JavaScript compares them.
fn repeated(bytes: &[u8]) -> Result<(), JsonError> {
    // One set of names for each object open at this point of the text, None for an array.
    let mut open: Vec<Option<HashSet<Vec<u16>>>> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'{' => open.push(Some(HashSet::new())),
            b'[' => open.push(None),
            b'}' | b']' => {
                open.pop();
            }
            b'"' => {
                let start = i + 1;
                i += 1;
                while bytes[i] != b'"' {
                    if bytes[i] == b'\\' {
                        i += 1;
                    }
                    i += 1;
                }
                // A string is a name when a `:` follows it.
                let mut next = i + 1;
                while matches!(bytes.get(next), Some(b' ' | b'\t' | b'\n' | b'\r')) {
                    next += 1;
                }
                if bytes.get(next) == Some(&b':') {
                    if let Some(Some(names)) = open.last_mut() {
                        let name = units(&bytes[start..i]);
                        if names.contains(&name) {
                            return Err(JsonError::Repeated(quoted(&name)));
                        }
                        names.insert(name);
                    }
                }
            }
            _ => {}
        }
        i += 1;
    }
    Ok(())
}

/// The UTF-16 units of the inside of a JSON string that serde_json has read, its escapes read. The inside is decoded once,
/// so a name is read in one pass (finding 3 of round 1).
fn units(inside: &[u8]) -> Vec<u16> {
    let text = std::str::from_utf8(inside).expect("serde_json read the text as UTF-8");
    let mut out = Vec::new();
    let mut chars = text.char_indices();
    while let Some((at, c)) = chars.next() {
        if c == '\\' {
            let (_, kind) = chars.next().expect("serde_json read the escape");
            let unit = match kind {
                'b' => 0x8,
                'f' => 0xc,
                'n' => 0xa,
                'r' => 0xd,
                't' => 0x9,
                'u' => {
                    let unit = escape(inside, at).expect("serde_json read the escape");
                    chars.nth(3);
                    unit as u16
                }
                other => other as u16,
            };
            out.push(unit);
        } else {
            out.extend(c.encode_utf16(&mut [0; 2]).iter());
        }
    }
    out
}

/// How many characters of a repeated name a fault shows.
const SHOWN: usize = 64;

/// A name, as a fault shows it, as `quoted` in the TypeScript: as #200's reasons show a name, but always quoted. Quoted as
/// JSON writes a text, cut at 64 characters with `…`, and every character of the categories Cc, Cf, Zl and Zp written as
/// `\uXXXX`, one beyond the first plane as its two units; \b, \f, \n, \r and \t as JSON writes them. A lone half of a
/// surrogate pair counts as one character and is written as `\uXXXX`, as JSON.stringify writes it.
fn quoted(name: &[u16]) -> String {
    let chars: Vec<Result<char, u16>> = char::decode_utf16(name.iter().copied())
        .map(|c| c.map_err(|e| e.unpaired_surrogate()))
        .collect();
    let mut out = String::from("\"");
    for c in chars.iter().take(SHOWN) {
        match *c {
            Ok('"') => out.push_str("\\\""),
            Ok('\\') => out.push_str("\\\\"),
            Ok('\u{8}') => out.push_str("\\b"),
            Ok('\u{c}') => out.push_str("\\f"),
            Ok('\n') => out.push_str("\\n"),
            Ok('\r') => out.push_str("\\r"),
            Ok('\t') => out.push_str("\\t"),
            Ok(c) if unsafe_to_show(c) => {
                for unit in c.encode_utf16(&mut [0; 2]) {
                    out.push_str(&format!("\\u{unit:04x}"));
                }
            }
            Ok(c) => out.push(c),
            Err(unit) => out.push_str(&format!("\\u{unit:04x}")),
        }
    }
    if chars.len() > SHOWN {
        out.push('…');
    }
    out.push('"');
    out
}

/// The characters of the general category Cf as of Unicode 17, the version of Node 24: the table of `FORMAT` in
/// `ledger/schema.rs`, which is private to it.
const FORMAT: [(u32, u32); 21] = [
    (0xad, 0xad),
    (0x600, 0x605),
    (0x61c, 0x61c),
    (0x6dd, 0x6dd),
    (0x70f, 0x70f),
    (0x890, 0x891),
    (0x8e2, 0x8e2),
    (0x180e, 0x180e),
    (0x200b, 0x200f),
    (0x202a, 0x202e),
    (0x2060, 0x2064),
    (0x2066, 0x206f),
    (0xfeff, 0xfeff),
    (0xfff9, 0xfffb),
    (0x110bd, 0x110bd),
    (0x110cd, 0x110cd),
    (0x13430, 0x1343f),
    (0x1bca0, 0x1bca3),
    (0x1d173, 0x1d17a),
    (0xe0001, 0xe0001),
    (0xe0020, 0xe007f),
];

/// Whether `c` is of the general category Cc, Cf, Zl or Zp.
fn unsafe_to_show(c: char) -> bool {
    let code = c as u32;
    c.is_control()
        || code == 0x2028
        || code == 0x2029
        || FORMAT.iter().any(|&(from, to)| (from..=to).contains(&code))
}

/// Refuses a text nested deeper than `limit`, as `checkDepth` does: each array and object inside another counts one,
/// brackets inside strings and after a `\` do not. The text is not read.
pub fn check_depth(bytes: &[u8], limit: usize) -> Result<(), JsonError> {
    // Signed, as in the TypeScript: a closing bracket too many lets as many more opening ones in.
    let mut depth: i64 = 0;
    let mut in_string = false;
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        if in_string {
            if c == b'\\' {
                i += 1;
            } else if c == b'"' {
                in_string = false;
            }
        } else if c == b'"' {
            in_string = true;
        } else if c == b'[' || c == b'{' {
            depth += 1;
            if depth > limit as i64 {
                return Err(JsonError::TooDeep);
            }
        } else if c == b']' || c == b'}' {
            depth -= 1;
        }
        i += 1;
    }
    Ok(())
}

/// The check on an event in its fixed form (`checkEventDepth`): its line holds it one level down, so it is at most 127
/// deep. The writer, `howl ingest` and `howl emit` hold an event to it.
pub fn check_event_depth(fixed: &[u8]) -> Result<(), JsonError> {
    check_depth(fixed, MAX_DEPTH - 1)
}

/// The nesting check, and where the hex digits of each lone surrogate escape start.
fn scan(bytes: &[u8]) -> Result<Vec<usize>, JsonError> {
    // Signed, as in the TypeScript: a closing bracket too many lets as many more opening ones in.
    let mut depth: i64 = 0;
    let mut in_string = false;
    let mut lone = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let c = bytes[i];
        if in_string {
            if c == b'\\' {
                if let Some(unit) = escape(bytes, i) {
                    if (0xd800..0xdc00).contains(&unit) {
                        match escape(bytes, i + 6) {
                            Some(low) if (0xdc00..0xe000).contains(&low) => i += 6,
                            _ => lone.push(i + 2),
                        }
                    } else if (0xdc00..0xe000).contains(&unit) {
                        lone.push(i + 2);
                    }
                    i += 5;
                } else {
                    i += 1;
                }
            } else if c == b'"' {
                in_string = false;
            }
        } else if c == b'"' {
            in_string = true;
        } else if c == b'[' || c == b'{' {
            depth += 1;
            if depth > MAX_DEPTH as i64 {
                return Err(JsonError::TooDeep);
            }
        } else if c == b']' || c == b'}' {
            depth -= 1;
        }
        i += 1;
    }
    Ok(lone)
}

/// The code unit of a `\uXXXX` escape at `at`, when there is one.
fn escape(bytes: &[u8], at: usize) -> Option<u32> {
    let digits = bytes.get(at..at + 6)?;
    if digits[0] != b'\\' || digits[1] != b'u' {
        return None;
    }
    let hex = std::str::from_utf8(&digits[2..]).ok()?;
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    u32::from_str_radix(hex, 16).ok()
}

/// serde_json, with its own limit of depth lifted: `scan` has bounded it already, at one more than serde_json's own.
///
/// The signed count of `scan` cannot let serde_json go deeper than 128: a `]` or `}` too many lowers the count only
/// after the first value has ended or where serde_json fails at once, so the extra `[` or `{` it lets past are never
/// read. Until serde_json fails, it agrees with `scan` on what is inside a string.
fn read(text: &str) -> Result<Value, JsonError> {
    let mut de = serde_json::Deserializer::from_str(text);
    de.disable_recursion_limit();
    let not_json = |_| JsonError::NotJson;
    let mut value = Value::deserialize(&mut de).map_err(not_json)?;
    de.end().map_err(not_json)?;
    as_doubles(&mut value);
    Ok(value)
}

/// Every number an f64, as JSON.parse makes it: an integer above 2^53 is rounded to the nearest double.
fn as_doubles(value: &mut Value) {
    match value {
        Value::Number(n) if !n.is_f64() => {
            let double = n.as_f64().expect("without arbitrary precision, a double");
            *n = Number::from_f64(double).expect("an integer is finite");
        }
        Value::Array(items) => items.iter_mut().for_each(as_doubles),
        Value::Object(members) => members.values_mut().for_each(as_doubles),
        _ => {}
    }
}
