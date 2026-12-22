mod browser;
mod facebook;
mod instagram;
mod manifest;
mod prepare;
mod r2;
mod scan;
mod secrets;
mod sendlog;
mod tiktok;
mod youtube;
mod youtube_send;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            r2::test_r2_connection,
            scan::scan_videos,
            manifest::set_release_date,
            manifest::set_platform_status,
            manifest::set_platform_time,
            manifest::set_platform_url,
            prepare::prepare_package,
            prepare::read_caption,
            prepare::local_status,
            prepare::delete_download,
            browser::list_browsers,
            browser::open_in_browser,
            secrets::secret_set,
            secrets::secret_has,
            secrets::secret_get,
            secrets::secret_delete,
            youtube::youtube_connect,
            youtube::youtube_check,
            youtube::youtube_disconnect,
            youtube_send::youtube_send,
            facebook::facebook_connect,
            facebook::facebook_check,
            facebook::facebook_disconnect,
            facebook::facebook_send,
            instagram::worker_check,
            instagram::instagram_sync,
            instagram::instagram_schedule,
            instagram::instagram_jobs,
            instagram::instagram_cancel,
            tiktok::tiktok_connect,
            tiktok::tiktok_check,
            tiktok::tiktok_disconnect,
            tiktok::tiktok_send,
            sendlog::sendlog_baca,
            sendlog::sendlog_buka_folder,
            sendlog::sendlog_hapus
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
