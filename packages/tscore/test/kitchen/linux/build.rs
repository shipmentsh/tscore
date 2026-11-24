fn main() {
    let status = std::process::Command::new("node").current_dir("..").args(["node_modules/tscore/dist/index.mjs", "cargo"]).status().expect("tscore needs node on PATH");
    assert!(status.success(), "tscore couldn't build the core");
}
