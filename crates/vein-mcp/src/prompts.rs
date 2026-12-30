//! MCP prompts: reusable instructions that clients expose as slash commands.
//!
//! The `skill` prompt serves the same workflow rules as the portable
//! `skills/vein-knowledge/SKILL.md` file, so clients that support MCP prompts
//! can invoke them with `/skill` (or a client-specific prefix) without a
//! separate skill installation.

use serde_json::{Value, json};

/// Name of the workflow prompt. Clients usually surface it as `/skill`.
pub const SKILL_PROMPT_NAME: &str = "skill";
pub const SKILL_PROMPT_TITLE: &str = "知脉笔记规范与工作流";
pub const SKILL_PROMPT_DESCRIPTION: &str = "按知脉规范执行只读检索/列表/反链、笔记字段与标题/正文规范、文件夹归属、核实/信任、精确链接、移动/归档/删除边界以及加密秘密安全流程；用户可用 /skill 调用，并可附带具体任务。";

/// Single source of truth for the portable skill; embedded at build time.
pub const SKILL_MARKDOWN: &str = include_str!("../../../skills/vein-knowledge/SKILL.md");

/// The skill text without its YAML frontmatter (which only configures
/// client-side skill discovery).
fn skill_body() -> &'static str {
    let text = SKILL_MARKDOWN
        .strip_prefix('\u{feff}')
        .unwrap_or(SKILL_MARKDOWN);
    if let Some(rest) = text.strip_prefix("---\n")
        && let Some(end) = rest.find("\n---\n")
    {
        return rest[end + "\n---\n".len()..].trim_start();
    }
    text
}

pub fn prompt_definitions() -> Vec<Value> {
    vec![json!({
        "name": SKILL_PROMPT_NAME,
        "title": SKILL_PROMPT_TITLE,
        "description": SKILL_PROMPT_DESCRIPTION,
        "arguments": [
            {
                "name": "task",
                "description": "可选：要交给 AI 处理的具体知脉任务；省略时按当前对话执行。",
                "required": false
            }
        ]
    })]
}

/// Build the `prompts/get` result for a prompt name and its arguments.
/// Returns a human-readable error message for unknown prompts or bad arguments
/// (mapped to JSON-RPC `-32602` by the server).
pub fn get_prompt(name: &str, arguments: &Value) -> Result<Value, String> {
    if name != SKILL_PROMPT_NAME {
        return Err(format!("unknown prompt: {name}"));
    }
    let task = match arguments.get("task") {
        None | Some(Value::Null) => None,
        Some(Value::String(task)) => {
            let trimmed = task.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        Some(_) => return Err("prompt argument `task` must be a string".to_string()),
    };
    let task_text = task.unwrap_or(
        "按当前对话中用户的要求执行；若用户尚未说明具体任务，先询问要处理什么，不要擅自写入知脉。",
    );
    let text = format!(
        "你正在执行知脉（Vein）的 `/{name}` 命令。请遵循下面的笔记规范与工作流，使用已连接的 vein_* MCP 工具完成用户的知脉任务。\n\n{body}\n\n## 本次任务\n{task_text}\n",
        body = skill_body()
    );
    Ok(json!({
        "description": SKILL_PROMPT_TITLE,
        "messages": [
            {
                "role": "user",
                "content": { "type": "text", "text": text }
            }
        ]
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skill_body_strips_frontmatter_and_keeps_title() {
        let body = skill_body();
        assert!(!body.starts_with("---"));
        assert!(body.starts_with("# Vein"));
        assert!(body.contains("vein_folders"));
        assert!(body.contains("一级标题"));
    }

    #[test]
    fn task_argument_is_optional_and_must_be_a_string() {
        let without = get_prompt("skill", &json!({})).unwrap();
        let text = without["messages"][0]["content"]["text"].as_str().unwrap();
        assert!(text.contains("## 本次任务"));
        assert!(text.contains("先询问要处理什么"));

        let with = get_prompt("skill", &json!({"task": "整理今天关于 SQLite 的讨论"})).unwrap();
        let text = with["messages"][0]["content"]["text"].as_str().unwrap();
        assert!(text.contains("整理今天关于 SQLite 的讨论"));

        assert!(get_prompt("skill", &json!({"task": 42})).is_err());
        assert!(get_prompt("other", &json!({})).is_err());
    }
}
