// #209: a member named twice in one object of a ledger line is a fault of the line, with the words of the TypeScript;
// a server file that names a member twice is read as no server file.
// The conformance of the whole text of `howl verify` with the TypeScript is test/repeated-member.test.ts.
// @code_class tests
use howl::inbox::deliver::read_server_file;
use howl::ledger::json::parse_json;
use howl::ledger::verify::{verify, Verdict};
use std::path::{Path, PathBuf};

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../test/fixtures")
        .join(name)
}

/// A folder of its own for one test.
fn folder(name: &str) -> PathBuf {
    let name = format!("howl-rust-repeated-{}-{name}", std::process::id());
    let dir = std::env::temp_dir().join(name);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// The words parse_json refuses `text` with.
fn refused(text: &str) -> String {
    match parse_json(text) {
        Ok(value) => panic!("{text} was read as {value}"),
        Err(e) => e.to_string(),
    }
}

fn twice(shown: &str) -> String {
    format!("not JSON: the member {shown} is named twice")
}

#[test]
fn r209_1_parse_json_refuses_a_member_named_twice_at_any_depth() {
    for (text, shown) in [
        (r#"{"a":1,"a":2}"#, r#""a""#),
        (r#"{"a":1,"a":1}"#, r#""a""#),
        (r#"{"sig":{"key":"f","key":"a"}}"#, r#""key""#),
        (r#"{"data":{"a":{"b":{"c":1,"c":2}}}}"#, r#""c""#),
        (r#"[1,{"z":1,"z":2}]"#, r#""z""#),
        (r#"{"x":[[{"deep":true,"deep":true}]]}"#, r#""deep""#),
    ] {
        assert_eq!(refused(text), twice(shown), "{text}");
    }
}

#[test]
fn r209_1_a_repeated_name_is_the_same_once_its_escapes_are_read_and_is_shown_as_the_typescript_shows_it(
) {
    for (text, shown) in [
        (r#"{"a":1,"a":2}"#, r#""a""#),
        (r#"{"\/":1,"/":2}"#, r#""/""#),
        (r#"{"a\"b":1,"a\"b":2}"#, r#""a\"b""#),
        (r#"{"\u001b[2J":1,"\u001b[2J":2}"#, r#""\u001b[2J""#),
        ("{\"a\u{200b}b\":1,\"a\u{200b}b\":2}", r#""a\u200bb""#),
        ("{\"a\u{200b}b\":1,\"a\\u200bb\":2}", r#""a\u200bb""#),
        ("{\"\u{feff}x\":1,\"\u{feff}x\":2}", r#""\ufeffx""#),
        (r#"{" ":1," ":2}"#, r#""\u2028""#),
        ("{\"\u{2029}\":1,\"\u{2029}\":2}", r#""\u2029""#),
        ("{\"\u{1D173}\":1,\"\u{1D173}\":2}", r#""\ud834\udd73""#),
    ] {
        assert_eq!(refused(text), twice(shown), "{text}");
    }
    let whole = "x".repeat(64);
    assert_eq!(
        refused(&format!(r#"{{"{whole}":1,"{whole}":2}}"#)),
        twice(&format!(r#""{whole}""#))
    );
}

#[test]
fn r209_1_a_repeated_name_of_200_characters_is_cut_at_64_with_an_ellipsis() {
    let name = "x".repeat(200);
    let said = refused(&format!(r#"{{"{name}":1,"{name}":2}}"#));
    assert!(
        said.starts_with(&format!(r#"not JSON: the member "{}"#, "x".repeat(64))),
        "{said}"
    );
    assert!(!said.contains(&"x".repeat(65)), "{said}");
    assert!(said.contains('…'), "{said}");
    assert!(said.ends_with(" is named twice"), "{said}");
}

#[test]
fn r209_1_names_that_differ_only_in_case_are_not_a_repeat() {
    assert!(parse_json(r#"{"a":1,"A":2}"#).is_ok());
}

#[test]
fn r209_17_the_fault_names_the_first_repeat_met_in_the_text() {
    for (text, shown) in [
        (r#"{"a":1,"b":1,"b":2,"a":2}"#, r#""b""#),
        (r#"{"a":1,"a":2,"b":1,"b":2}"#, r#""a""#),
        (r#"{"a":1,"a":2,"a":3}"#, r#""a""#),
        (r#"{"a":1,"x":{"b":1,"b":2},"a":2}"#, r#""b""#),
        (r#"{"a":1,"a":2,"x":{"b":1,"b":2}}"#, r#""a""#),
        (r#"{"prev":1,"event":{"b":1,"b":2},"prev":1}"#, r#""b""#),
    ] {
        assert_eq!(refused(text), twice(shown), "{text}");
    }
}

#[test]
fn r209_2_verify_fails_at_the_line_with_a_member_repeated_in_sig_in_data_in_the_event_and_at_the_top(
) {
    for (file, shown) in [
        ("sig", r#""key""#),
        ("data", r#""source""#),
        ("event", r#""id""#),
        ("top", r#""prev""#),
    ] {
        let Verdict::Fails {
            lines,
            line,
            faults,
        } = verify(&fixture(&format!("repeated-member/{file}.jsonl"))).unwrap()
        else {
            panic!("{file}: it holds");
        };
        assert_eq!((lines, line), (2, 3), "{file}");
        assert_eq!(
            faults,
            [format!(
                "the line is not JSON: the member {shown} is named twice"
            )],
            "{file}"
        );
    }
}

#[test]
fn r209_6_the_same_ledger_without_the_repeat_holds() {
    let Verdict::Holds { lines, .. } = verify(&fixture("ledger-signed.jsonl")).unwrap() else {
        panic!("it does not hold");
    };
    assert_eq!(lines, 5);
}

#[test]
fn r209_16_a_server_file_that_names_a_member_twice_is_read_as_no_server_file() {
    let dir = folder("server-file");
    let pid = std::process::id();
    let token = "a".repeat(64);
    let path = dir.join("server.json");
    for text in [
        format!(
            r#"{{"url":"http://127.0.0.1:9","url":"http://127.0.0.1:8","token":"{token}","pid":{pid}}}"#
        ),
        format!(r#"{{"url":"http://127.0.0.1:8","token":"{token}","pid":{pid},"pid":{pid}}}"#),
    ] {
        std::fs::write(&path, &text).unwrap();
        assert!(read_server_file(path.to_str().unwrap()).is_none(), "{text}");
    }
}

#[test]
fn r209_16_the_same_server_file_without_the_repeat_is_read() {
    let dir = folder("server-file-once");
    let pid = std::process::id();
    let path = dir.join("server.json");
    std::fs::write(
        &path,
        format!(
            r#"{{"url":"http://127.0.0.1:8","token":"{}","pid":{pid}}}"#,
            "a".repeat(64)
        ),
    )
    .unwrap();
    let read = read_server_file(path.to_str().unwrap()).expect("read");
    assert_eq!(read.url, "http://127.0.0.1:8");
}

#[test]
fn r209_17_a_repeat_is_named_before_a_number_beyond_a_double_is_refused() {
    // 209.review.q1, answered 1: the words of the TypeScript, which names the repeat first.
    for text in [
        r#"{"a":1e999,"a":2}"#,
        r#"{"a":2,"a":1e999}"#,
        r#"{"x":1e999,"a":1,"a":2}"#,
        r#"{"x":-1e999,"a":1,"a":2,"s":"\udc00"}"#,
    ] {
        assert_eq!(refused(text), twice(r#""a""#), "{text}");
    }
    assert_eq!(refused(r#"{"a":1e999}"#), "not JSON");
    assert_eq!(refused(r#"{"a":1e999,"b":2"#), "not JSON");
}

#[test]
fn r209_1_a_long_repeated_name_is_read_in_one_pass() {
    // Finding 3 of round 1: a name read once per character takes time as the square of its length.
    let name = "é".repeat(1 << 20);
    let text = format!(r#"{{"{name}":1,"{name}":2}}"#);
    let started = std::time::Instant::now();
    let said = refused(&text);
    let took = started.elapsed();
    assert!(said.ends_with("…\" is named twice"), "{said}");
    assert!(took < std::time::Duration::from_secs(5), "took {took:?}");
}
