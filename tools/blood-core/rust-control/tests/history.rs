use memphis_control::{apply, decide, parse_event, replay, view, Access, Invalid, State};

#[test]
fn rejected_policy_preserves_state() {
    let s = replay(b"1 1 limit 0 30").unwrap().report.state;
    let before = s;
    let event = parse_event("2 2 sample 2 ok 5").unwrap();
    for threshold in [0, 10, 101, u64::MAX] {
        assert!(memphis_control::decide_at(&s, event, threshold).is_err());
        assert_eq!(s, before);
    }
}

#[test]
fn transition_is_bound_to_the_exact_input() {
    let mut a = replay(b"1 1 limit 0 30").unwrap().report.state;
    let mut b = replay(b"1 1 limit 0 40").unwrap().report.state;
    let event = parse_event("2 2 sample 2 ok 10").unwrap();
    let before = a;
    let change = decide(&a, event).unwrap();
    let duplicate = decide(&a, event).unwrap();
    let foreign = decide(&a, event).unwrap();
    assert!(change.proposal().is_some());
    assert_eq!(a, before);
    let unchanged = b;
    assert_eq!(apply(&mut b, foreign), Err(Invalid));
    assert_eq!(b, unchanged);
    assert_eq!(apply(&mut a, change), Ok("shed_for_reserve"));
    let applied = a;
    assert_eq!(apply(&mut a, duplicate), Err(Invalid));
    assert_eq!(a, applied);
    assert_eq!(view(&a, Access::Owner).unwrap().value, 30);
    assert_eq!(
        view(&a, Access::Guest),
        view(&State::default(), Access::Guest)
    );
}

#[test]
fn halt_allows_settlement_but_no_second_dispatch() {
    let pending = replay(b"1 1 sample 1 fault 99\n2 2 halt")
        .unwrap()
        .report
        .state;
    let event = parse_event("3 3 applied 1").unwrap();
    let receipt = decide(&pending, event).unwrap();
    assert!(receipt.proposal().is_none());
    let mut state = pending;
    assert_eq!(apply(&mut state, receipt), Ok("applied"));
    for line in ["4 4 limit 0 50", "4 4 applied 1", "4 4 refused 1"] {
        assert!(decide(&state, parse_event(line).unwrap()).is_err());
    }
    let halted = decide(&state, parse_event("4 4 sample 4 fault 3").unwrap()).unwrap();
    assert!(halted.proposal().is_none());
    assert_eq!(apply(&mut state, halted), Ok("halted"));
}

#[test]
fn no_partial_report_on_invalid_tail() {
    let mut history = include_bytes!("../../example.events").to_vec();
    assert!(replay(&history).is_ok());
    history.extend_from_slice(b"11 201 sample 201 fault 50\n12 202 applied 8\n");
    assert_eq!(replay(&history).unwrap_err(), Invalid);
}
