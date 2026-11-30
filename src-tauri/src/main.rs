#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use serialport::{ClearBuffer, SerialPort};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::State;

struct SerialState(Mutex<HashMap<String, Box<dyn SerialPort>>>);

#[derive(Serialize)]
struct PortDescriptor {
    name: String,
    label: String,
}

#[tauri::command]
fn serial_list_ports() -> Result<Vec<PortDescriptor>, String> {
    let ports = serialport::available_ports().map_err(|e| e.to_string())?;
    Ok(ports
        .into_iter()
        .map(|p| PortDescriptor {
            label: p.port_name.clone(),
            name: p.port_name,
        })
        .collect())
}

#[tauri::command]
fn serial_open(state: State<SerialState>, port_name: String, baud_rate: u32) -> Result<(), String> {
    let mut map = state.0.lock().map_err(|e| e.to_string())?;
    map.remove(&port_name);
    let port = serialport::new(&port_name, baud_rate)
        .timeout(Duration::from_millis(50))
        .open()
        .map_err(|e| e.to_string())?;
    map.insert(port_name, port);
    Ok(())
}

#[tauri::command]
fn serial_close(state: State<SerialState>, port_name: String) -> Result<(), String> {
    let mut map = state.0.lock().map_err(|e| e.to_string())?;
    map.remove(&port_name);
    Ok(())
}

#[tauri::command]
fn serial_set_signals(state: State<SerialState>, port_name: String, dtr: bool, rts: bool) -> Result<(), String> {
    let mut map = state.0.lock().map_err(|e| e.to_string())?;
    let port = map.get_mut(&port_name).ok_or("Port not open")?;
    port.write_data_terminal_ready(dtr).map_err(|e| e.to_string())?;
    port.write_request_to_send(rts).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn serial_drain(state: State<SerialState>, port_name: String) -> Result<(), String> {
    let mut map = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(port) = map.get_mut(&port_name) {
        let _ = port.clear(ClearBuffer::Input);
    }
    Ok(())
}

#[tauri::command]
fn serial_write(state: State<SerialState>, port_name: String, data: Vec<u8>) -> Result<(), String> {
    let mut map = state.0.lock().map_err(|e| e.to_string())?;
    let port = map.get_mut(&port_name).ok_or("Port not open")?;
    port.write_all(&data).map_err(|e| e.to_string())?;
    port.flush().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn serial_read_exact(
    state: State<SerialState>,
    port_name: String,
    length: usize,
    timeout_ms: u64,
) -> Result<Vec<u8>, String> {
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut out = Vec::with_capacity(length);
    let mut buf = [0u8; 256];
    while out.len() < length {
        if Instant::now() >= deadline {
            return Err("控制板回應逾時".into());
        }
        let need = (length - out.len()).min(buf.len());
        let mut map = state.0.lock().map_err(|e| e.to_string())?;
        let port = map.get_mut(&port_name).ok_or("Port not open")?;
        match port.read(&mut buf[..need]) {
            Ok(n) if n > 0 => out.extend_from_slice(&buf[..n]),
            _ => {
                drop(map);
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
    Ok(out)
}

#[tauri::command]
fn serial_read_line(
    state: State<SerialState>,
    port_name: String,
    timeout_ms: u64,
) -> Result<String, String> {
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut bytes = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        if Instant::now() >= deadline {
            return Err("控制板回應逾時".into());
        }
        let mut map = state.0.lock().map_err(|e| e.to_string())?;
        let port = map.get_mut(&port_name).ok_or("Port not open")?;
        match port.read(&mut byte) {
            Ok(1) => {
                if byte[0] == b'\n' {
                    break;
                }
                if byte[0] != b'\r' {
                    bytes.push(byte[0]);
                }
            }
            _ => {
                drop(map);
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn main() {
    tauri::Builder::default()
        .manage(SerialState(Mutex::new(HashMap::new())))
        .invoke_handler(tauri::generate_handler![
            serial_list_ports,
            serial_open,
            serial_close,
            serial_set_signals,
            serial_drain,
            serial_write,
            serial_read_exact,
            serial_read_line,
        ])
        .run(tauri::generate_context!())
        .expect("error while running YZESBlock desktop");
}
