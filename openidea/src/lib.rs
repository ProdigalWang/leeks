use openidea_plugin::{
    Error, HttpRequest, Invocation, Plugin, host, register_plugin,
    views::{View, ViewEvent, Viewport, Views},
};
use serde_json::{Value, json};

const STORAGE_KEY: &str = "watchlists.v1";

#[derive(Default)]
struct Leeks;

impl Plugin for Leeks {
    fn run_command(
        &mut self,
        id: &str,
        _: &Invocation,
        _: Option<&str>,
    ) -> Result<Option<String>, Error> {
        Err(Error::NotFound(id.into()))
    }
}

// The web page supplies symbols only. Never accept a URL, headers or a storage key from it.
fn quotes(market: &str, codes: &Value) -> Result<Value, String> {
    let codes = codes
        .as_array()
        .filter(|v| (1..=100).contains(&v.len()))
        .ok_or("自选数量应为 1–100")?;
    let mut symbols = Vec::new();
    for code in codes {
        let code = code.as_str().ok_or("无效代码")?;
        match market {
            "stock"
                if (3..=18).contains(&code.len())
                    && code
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
                    && matches!(&code[..2], "sh" | "sz" | "bj" | "hk" | "us") =>
            {
                symbols.push(code.to_owned())
            }
            "fund" if code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit()) => {
                symbols.push(format!("fu_{code}"))
            }
            _ => return Err("无效代码".into()),
        }
    }
    let list = symbols.join(",");
    let mut req = if market == "stock" {
        HttpRequest::get(&format!("https://qt.gtimg.cn/q={list}"))
    } else {
        HttpRequest::get(&format!("https://hq.sinajs.cn/list={list}"))
            .header("Referer", "https://finance.sina.com.cn")
    };
    req.timeout_ms = Some(8000);
    let response = host::fetch(&req).map_err(|e| format!("行情请求失败 {e}"))?;
    if response.status != 200 {
        return Err(format!("行情接口返回 HTTP {}", response.status));
    }
    let (text, _, _) = encoding_rs::GB18030.decode(&response.body);
    Ok(Value::String(text.into_owned()))
}

fn dispatch(request: &Value) -> Result<Value, String> {
    match request["op"].as_str() {
        Some("load") => match host::storage::get(STORAGE_KEY).map_err(|e| e.to_string())? {
            Some(data) => serde_json::from_str(&data).map_err(|_| "读取自选配置失败".into()),
            None => Ok(Value::Null),
        },
        Some("save") if request["settings"].is_object() => {
            host::storage::set(STORAGE_KEY, &request["settings"].to_string())
                .map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        Some(market @ ("stock" | "fund")) => quotes(market, &request["codes"]),
        _ => Err("未知操作".into()),
    }
}

impl Views for Leeks {
    fn render(&mut self, _: &str, _: Option<Viewport>, _: &Invocation) -> Result<View, Error> {
        Ok(View::message(""))
    }

    fn handle(&mut self, view: &str, event: ViewEvent, _: &Invocation) -> Result<(), Error> {
        if let ViewEvent::Message(text) = event {
            let request: Value =
                serde_json::from_str(&text).map_err(|e| Error::Invalid(e.to_string()))?;
            let id = &request["id"];
            let reply = match dispatch(&request) {
                Ok(data) => json!({"id": id, "data": data}),
                Err(error) => json!({"id": id, "error": error}),
            };
            host::post_view_message(view, &reply.to_string())?;
        }
        Ok(())
    }
}

register_plugin!(Leeks, views);

#[cfg(test)]
mod tests {
    use super::*;
    use openidea_plugin::{HttpResponse, mock::MockHost};

    #[test]
    fn saved_list_survives_a_new_instance() {
        let host = MockHost::install().with_capabilities(&["storage"]);
        let settings = json!({"stock": "hk00700,200,100", "fund": ""});
        dispatch(&json!({"op":"save", "settings":settings})).unwrap();
        let msg = ViewEvent::Message(json!({"op":"load","id":5}).to_string());
        Leeks.handle("market", msg, &host.invocation()).unwrap();
        let (view, reply) = &host.view_messages()[0];
        assert_eq!(view, "market");
        assert_eq!(
            serde_json::from_str::<Value>(reply).unwrap(),
            json!({"id":5,"data":settings})
        );
        assert_eq!(host.fetches(), 0);
    }

    #[test]
    fn fund_request_uses_referer_and_decodes_chinese() {
        let host = MockHost::install().with_capabilities(&["net:hq.sinajs.cn"]);
        host.on_fetch(|req| {
            assert_eq!(req.url, "https://hq.sinajs.cn/list=fu_006250,fu_110013");
            assert_eq!(req.headers[0].0, "Referer");
            let body = encoding_rs::GB18030.encode("基金净值").0.into_owned();
            Ok(HttpResponse {
                status: 200,
                body,
                ..Default::default()
            })
        });
        assert_eq!(
            quotes("fund", &json!(["006250", "110013"])).unwrap(),
            "基金净值"
        );
    }

    #[test]
    fn only_symbols_can_leave_the_plugin() {
        let host = MockHost::install().with_capabilities(&["net:qt.gtimg.cn"]);
        for code in ["sh600519,10,20", "usAAPL?x=1", "hk00700&x", "基金"] {
            assert!(quotes("stock", &json!([code])).is_err());
        }
        assert_eq!(host.fetches(), 0);
        host.on_fetch(|req| {
            assert_eq!(req.url, "https://qt.gtimg.cn/q=usAAPL,hk00700");
            Ok(HttpResponse {
                status: 503,
                ..Default::default()
            })
        });
        assert!(
            quotes("stock", &json!(["usAAPL", "hk00700"]))
                .unwrap_err()
                .contains("503")
        );
    }
}
