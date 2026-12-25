<?php
/**
 * Signal file: a tiny static JSON file per room that tells browsers whether something changed.
 *
 * Browsers read the file first (served by the web server, no PHP and no database) and only call
 * GET /messages when it changed. The file is a HINT, never the source of truth:
 *
 * - It holds a random token that is new on every write, so a client compares tokens, not message
 *   IDs. Two writes at the same moment can finish in any order: the token still changes, so nobody
 *   misses the second message.
 * - It is written AFTER the message is in the database and AFTER the cache generation changed, so
 *   a client that sees the new token always reads fresh data.
 * - GET /messages returns the token as it was BEFORE it read the database. A message saved in
 *   between has a newer token, so the client asks again instead of believing it is up to date.
 * - It never holds messages, names or room names (the file name is a keyed hash).
 * - If it cannot be written it is removed, and clients go back to asking GET /messages directly.
 *   chat.js also asks GET /messages now and then no matter what the file says, and stops using a
 *   file that turns out to be stale (for example cached by a CDN).
 *
 * @package Init_Chat_Engine
 * @since   1.4.4
 */

defined( 'ABSPATH' ) || exit;

// phpcs:disable WordPress.WP.AlternativeFunctions -- Tiny files written on every message: WP_Filesystem may need FTP credentials and is not loaded on REST requests.
// phpcs:disable WordPress.PHP.NoSilencedErrors.Discouraged -- A read-only or full disk is expected and handled (clients fall back to REST); a PHP warning would break the JSON response.

/**
 * Whether the signal file is used.
 *
 * @since 1.4.4
 *
 * @return bool
 */
function init_plugin_suite_chat_engine_signal_enabled() {
	$settings = init_plugin_suite_chat_engine_get_all_settings();

	/**
	 * Filters whether browsers check the static signal file before calling GET /messages.
	 *
	 * @since 1.4.4
	 *
	 * @param bool $enabled Default true, unless turned off under Settings → Advanced.
	 */
	return (bool) apply_filters( 'init_plugin_suite_chat_engine_signal_enabled', empty( $settings['disable_signal'] ) );
}

/**
 * Folder and URL of the signal files.
 *
 * @since 1.4.4
 *
 * @return array|null { dir:string, url:string } without trailing slashes, or null.
 */
function init_plugin_suite_chat_engine_signal_location() {
	$uploads = wp_upload_dir( null, false );

	$location = array(
		'dir' => empty( $uploads['basedir'] ) ? '' : $uploads['basedir'] . '/init-chat-engine',
		'url' => empty( $uploads['baseurl'] ) ? '' : $uploads['baseurl'] . '/init-chat-engine',
	);

	/**
	 * Filters where the signal files live. The URL must be on the same domain as the site.
	 *
	 * @since 1.4.4
	 *
	 * @param array $location { dir, url }.
	 */
	$location = apply_filters( 'init_plugin_suite_chat_engine_signal_location', $location );

	if ( ! is_array( $location ) || empty( $location['dir'] ) || empty( $location['url'] ) ) {
		return null;
	}

	return array(
		'dir' => untrailingslashit( (string) $location['dir'] ),
		'url' => untrailingslashit( (string) $location['url'] ),
	);
}

/**
 * File name of a room. A keyed hash, so the name of a private room cannot be guessed from it.
 *
 * @since 1.4.4
 *
 * @param string $room Room name ('' = default room).
 * @return string
 */
function init_plugin_suite_chat_engine_signal_filename( $room ) {
	return substr( hash_hmac( 'sha256', 'init-chat-engine|signal|' . $room, wp_salt( 'auth' ) ), 0, 24 ) . '.json';
}

/**
 * Decode a signal file.
 *
 * @since 1.4.4
 *
 * @param string $path Full path.
 * @return array|null { v:string, i:int, t:int }
 */
function init_plugin_suite_chat_engine_signal_read_file( $path ) {
	$raw  = is_file( $path ) ? @file_get_contents( $path ) : false;
	$data = $raw ? json_decode( $raw, true ) : null;

	if ( ! is_array( $data ) || empty( $data['v'] ) || ! is_string( $data['v'] ) ) {
		return null;
	}

	return array(
		'v' => $data['v'],
		'i' => isset( $data['i'] ) ? (int) $data['i'] : 0,
		't' => isset( $data['t'] ) ? (int) $data['t'] : 0,
	);
}

/**
 * Write a new token to a signal file.
 *
 * Written to a temporary file and renamed, so a browser never reads half a file.
 *
 * @since 1.4.4
 *
 * @param string $path      Full path.
 * @param int    $latest_id Newest message ID when a message was just saved, 0 for other changes.
 * @return array|null The data written, or null when it could not be written.
 */
function init_plugin_suite_chat_engine_signal_write_file( $path, $latest_id = 0 ) {
	$dir = dirname( $path );

	if ( ! is_dir( $dir ) ) {
		if ( ! wp_mkdir_p( $dir ) ) {
			return null;
		}
		// No directory listing.
		@file_put_contents( $dir . '/index.php', "<?php\n// Silence is golden.\n" );
	}

	// The time only moves forward, even if the server clock is set back.
	$old  = init_plugin_suite_chat_engine_signal_read_file( $path );
	$time = (int) round( microtime( true ) * 1000 );
	$time = $old ? max( $time, $old['t'] + 1 ) : $time;

	$data = array(
		'v' => str_replace( '-', '', wp_generate_uuid4() ),
		'i' => max( 0, (int) $latest_id ),
		't' => $time,
	);

	$json = wp_json_encode( $data );
	$temp = $path . '.' . $data['v'] . '.tmp';
	$done = false;

	if ( strlen( $json ) === @file_put_contents( $temp, $json ) ) {
		// Same permissions as an uploaded file, so the web server can read it.
		$stat = @stat( $dir );
		if ( $stat ) {
			@chmod( $temp, $stat['mode'] & 0000666 );
		}

		// Windows may refuse to rename over a file that is being read: write in place then.
		$done = @rename( $temp, $path ) || strlen( $json ) === @file_put_contents( $path, $json, LOCK_EX );
	}

	if ( is_file( $temp ) ) {
		@unlink( $temp );
	}

	if ( ! $done ) {
		// An old token must not stay behind and say "nothing new".
		@unlink( $path );
		return null;
	}

	return $data;
}

/**
 * Tell browsers that a room changed. Call it after the change is saved and the caches are cleared.
 *
 * @since 1.4.4
 *
 * @param string|null $room      Room, or null after a bulk change (the default room and the rooms
 *                               used most recently; quiet rooms notice at their next full check).
 * @param int         $latest_id Newest message ID, 0 when the change is not a new message.
 * @return void
 */
function init_plugin_suite_chat_engine_signal_bump( $room, $latest_id = 0 ) {
	if ( ! init_plugin_suite_chat_engine_signal_enabled() ) {
		return;
	}

	$location = init_plugin_suite_chat_engine_signal_location();
	if ( ! $location ) {
		return;
	}

	if ( null !== $room ) {
		init_plugin_suite_chat_engine_signal_write_file( $location['dir'] . '/' . init_plugin_suite_chat_engine_signal_filename( (string) $room ), $latest_id );
		return;
	}

	$times = array();
	foreach ( (array) glob( $location['dir'] . '/*.json' ) as $path ) {
		$times[ $path ] = (int) @filemtime( $path );
	}
	arsort( $times );

	$paths   = array_slice( array_keys( $times ), 0, 50 );
	$paths[] = $location['dir'] . '/' . init_plugin_suite_chat_engine_signal_filename( '' );

	foreach ( array_unique( $paths ) as $path ) {
		init_plugin_suite_chat_engine_signal_write_file( $path );
	}
}

/**
 * Signal data for a GET /messages response. MUST be called before the database is read.
 *
 * @since 1.4.4
 *
 * @param string $room   Room name.
 * @param bool   $create Create the file when it does not exist yet.
 * @return array|null { url:string, v:string, t:int }, or null when the file is not available.
 */
function init_plugin_suite_chat_engine_signal_payload( $room, $create = true ) {
	if ( ! init_plugin_suite_chat_engine_signal_enabled() ) {
		return null;
	}

	$location = init_plugin_suite_chat_engine_signal_location();
	if ( ! $location ) {
		return null;
	}

	$name = init_plugin_suite_chat_engine_signal_filename( (string) $room );
	$path = $location['dir'] . '/' . $name;
	$data = init_plugin_suite_chat_engine_signal_read_file( $path );

	if ( ! $data && ! $create ) {
		return null;
	}

	if ( ! $data ) {
		// First visit after the update, or the file was cleaned up. A failed attempt is remembered
		// for a few minutes, so a read-only site does not try again on every request.
		if ( get_transient( 'init_chat_signal_failed' ) ) {
			return null;
		}

		$data = init_plugin_suite_chat_engine_signal_write_file( $path );
		if ( ! $data ) {
			set_transient( 'init_chat_signal_failed', 1, 10 * MINUTE_IN_SECONDS );
			return null;
		}
	}

	return array(
		'url' => $location['url'] . '/' . $name,
		'v'   => $data['v'],
		't'   => $data['t'],
	);
}

/**
 * Delete signal files.
 *
 * @since 1.4.4
 *
 * @param int $older_than Only files not changed for this many seconds. 0 = all files and the folder.
 * @return void
 */
function init_plugin_suite_chat_engine_signal_delete_files( $older_than = 0 ) {
	$location = init_plugin_suite_chat_engine_signal_location();
	if ( ! $location || ! is_dir( $location['dir'] ) ) {
		return;
	}

	$dir = $location['dir'];
	$now = time();

	foreach ( (array) glob( $dir . '/*.json' ) as $path ) {
		if ( $older_than <= 0 || $now - (int) @filemtime( $path ) > $older_than ) {
			@unlink( $path );
		}
	}

	// Left behind by a request that was cut off while writing.
	foreach ( (array) glob( $dir . '/*.json.*.tmp' ) as $path ) {
		if ( $older_than <= 0 || $now - (int) @filemtime( $path ) > HOUR_IN_SECONDS ) {
			@unlink( $path );
		}
	}

	if ( $older_than <= 0 ) {
		@unlink( $dir . '/index.php' );
		@rmdir( $dir );
	}
}

add_action( 'update_option_init_chat_advanced_settings', 'init_plugin_suite_chat_engine_signal_settings_changed', 10, 2 );
add_action( 'add_option_init_chat_advanced_settings', 'init_plugin_suite_chat_engine_signal_settings_changed', 10, 2 );

/**
 * Remove the files when the feature is turned off: open tabs get a 404 and go back to REST.
 *
 * @since 1.4.4
 *
 * @param mixed $old_value Old settings (the option name the first time they are saved).
 * @param mixed $value     New settings.
 * @return void
 */
function init_plugin_suite_chat_engine_signal_settings_changed( $old_value, $value ) {
	delete_transient( 'init_chat_signal_failed' );

	if ( is_array( $value ) && ! empty( $value['disable_signal'] ) ) {
		init_plugin_suite_chat_engine_signal_delete_files();
	}
}
