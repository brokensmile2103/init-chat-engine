<?php
/**
 * Seen receipts ("Seen by"), Messenger style.
 *
 * Each logged-in member appears once, under the newest message they have actually seen
 * (chat open, visible and scrolled to the bottom). The read position is sent with the
 * normal poll request (seen_id), so there is no extra request.
 *
 * Storage: one transient per room, { v: version, r: { user_id: [ message_id, time ] } }.
 * With a persistent object cache it lives in memory; without one, in wp_options. It is
 * only written when a member's position moves forward (at most once per 10 seconds per
 * member), readers older than the "keep" setting are dropped and the list is capped,
 * so the size stays bounded. Two members writing at the same moment may overwrite each
 * other; the next poll of the member who lost writes again, so it heals in seconds.
 *
 * Only logged-in members are recorded and only logged-in members receive the list.
 *
 * @package Init_Chat_Engine
 * @since   1.4.1
 */

defined( 'ABSPATH' ) || exit;

/**
 * Whether seen receipts are on.
 *
 * @return bool
 */
function init_plugin_suite_chat_engine_seen_enabled() {
	$settings = init_plugin_suite_chat_engine_get_all_settings();
	return ! empty( $settings['seen_receipts'] );
}

/**
 * Settings of the feature, with defaults and limits.
 *
 * @return array { max_avatars:int, keep:int (seconds), max_readers:int }
 */
function init_plugin_suite_chat_engine_seen_config() {
	$settings = init_plugin_suite_chat_engine_get_all_settings();

	$max_avatars = isset( $settings['seen_max_avatars'] ) ? (int) $settings['seen_max_avatars'] : 5;
	$keep_hours  = isset( $settings['seen_keep_hours'] ) ? (int) $settings['seen_keep_hours'] : 24;

	/**
	 * Filters how many readers are kept per room (most recent first).
	 *
	 * @since 1.4.1
	 *
	 * @param int $max Default 200.
	 */
	$max_readers = (int) apply_filters( 'init_plugin_suite_chat_engine_seen_max_readers', 200 );

	return array(
		'max_avatars' => max( 1, min( 10, $max_avatars ) ),
		'keep'        => max( 1, min( 168, $keep_hours ) ) * HOUR_IN_SECONDS,
		'max_readers' => max( 10, min( 1000, $max_readers ) ),
	);
}

/**
 * Transient name of a room.
 *
 * @param string $room Room.
 * @return string
 */
function init_plugin_suite_chat_engine_seen_key( $room ) {
	return 'init_chat_seen_' . substr( md5( '' === $room ? '(default)' : (string) $room ), 0, 16 );
}

/**
 * Stored data of a room.
 *
 * @param string $room Room.
 * @return array { v:string, r:array<int, array{0:int,1:int}> }
 */
function init_plugin_suite_chat_engine_seen_get( $room ) {
	$data = get_transient( init_plugin_suite_chat_engine_seen_key( $room ) );

	if ( ! is_array( $data ) || ! isset( $data['r'] ) || ! is_array( $data['r'] ) ) {
		return array(
			'v' => '',
			'r' => array(),
		);
	}

	return $data;
}

/**
 * Version of a reader list: changes only when someone's position changes (not their time).
 *
 * @param array $readers user_id => [ message_id, time ].
 * @return string
 */
function init_plugin_suite_chat_engine_seen_version( array $readers ) {
	$positions = array();
	foreach ( $readers as $uid => $entry ) {
		$positions[ (int) $uid ] = (int) $entry[0];
	}
	ksort( $positions );

	return substr( md5( wp_json_encode( $positions ) ), 0, 12 );
}

/**
 * Record that a member has seen the room up to a message.
 *
 * @param string $room      Room.
 * @param int    $user_id   Member.
 * @param int    $seen_id   Newest message the member has seen (from the client).
 * @param int    $latest_id Newest message of the room (the position is never ahead of it).
 * @return void
 */
function init_plugin_suite_chat_engine_seen_record( $room, $user_id, $seen_id, $latest_id ) {
	$user_id = (int) $user_id;
	$seen_id = min( (int) $seen_id, (int) $latest_id );

	if ( $user_id <= 0 || $seen_id <= 0 ) {
		return;
	}

	/**
	 * Filters whether a member's read position is recorded (return false to hide a member,
	 * e.g. an administrator reading "invisibly").
	 *
	 * @since 1.4.1
	 *
	 * @param bool   $track   Default true.
	 * @param int    $user_id Member.
	 * @param string $room    Room.
	 */
	if ( ! apply_filters( 'init_plugin_suite_chat_engine_seen_track_user', true, $user_id, $room ) ) {
		return;
	}

	$data  = init_plugin_suite_chat_engine_seen_get( $room );
	$now   = time();
	$conf  = init_plugin_suite_chat_engine_seen_config();
	$entry = isset( $data['r'][ $user_id ] ) ? $data['r'][ $user_id ] : null;

	if ( $entry ) {
		$stored_id   = (int) $entry[0];
		$stored_time = (int) $entry[1];

		// Nothing new: only refresh the time now and then, so a member who keeps the chat
		// open (with no new messages) is not dropped as "old".
		if ( $seen_id <= $stored_id && ( $now - $stored_time ) < $conf['keep'] / 2 ) {
			return;
		}

		// Moved forward: at most one write per 10 seconds per member. The next poll sends
		// the position again, so nothing is lost.
		if ( $seen_id > $stored_id && ( $now - $stored_time ) < 10 ) {
			return;
		}

		$seen_id = max( $seen_id, $stored_id );
	}

	$readers             = $data['r'];
	$readers[ $user_id ] = array( $seen_id, $now );

	// Drop old readers, keep the most recent ones.
	$cutoff = $now - $conf['keep'];
	foreach ( $readers as $uid => $item ) {
		if ( ! is_array( $item ) || (int) $item[1] < $cutoff ) {
			unset( $readers[ $uid ] );
		}
	}
	if ( count( $readers ) > $conf['max_readers'] ) {
		uasort(
			$readers,
			function ( $a, $b ) {
				return (int) $b[1] - (int) $a[1];
			}
		);
		$readers = array_slice( $readers, 0, $conf['max_readers'], true );
	}

	set_transient(
		init_plugin_suite_chat_engine_seen_key( $room ),
		array(
			'v' => init_plugin_suite_chat_engine_seen_version( $readers ),
			'r' => $readers,
		),
		$conf['keep']
	);
}

/**
 * Reader list for the client, or null when the client already has this version.
 *
 * The positions ( r: [ [ user_id, message_id ], … ] ) are always complete, newest reader
 * first. Profiles ( u: { user_id: [ name, avatar ] } ) are only sent for readers whose
 * position changed after $since (the client keeps the others), or for everyone when
 * $since is 0.
 *
 * @param string $room      Room.
 * @param string $client_v  Version the client has.
 * @param int    $since     Server time of the client's last list (0 = send all profiles).
 * @return array|null
 */
function init_plugin_suite_chat_engine_seen_payload( $room, $client_v, $since ) {
	$data = init_plugin_suite_chat_engine_seen_get( $room );

	if ( '' !== $client_v && $client_v === $data['v'] ) {
		return null;
	}

	$readers = $data['r'];
	uasort(
		$readers,
		function ( $a, $b ) {
			return (int) $b[1] - (int) $a[1];
		}
	);

	$ids = array_map( 'intval', array_keys( $readers ) );
	if ( $ids ) {
		cache_users( $ids );
	}

	$since     = (int) $since;
	$positions = array();
	$profiles  = array();

	foreach ( $readers as $uid => $entry ) {
		$uid  = (int) $uid;
		$user = get_userdata( $uid );
		if ( ! $user ) {
			continue;
		}

		$positions[] = array( $uid, (int) $entry[0] );

		if ( $since <= 0 || (int) $entry[1] >= $since ) {
			$profiles[ $uid ] = array(
				wp_strip_all_tags( $user->display_name ? $user->display_name : $user->user_login ),
				esc_url_raw( (string) get_avatar_url( $uid, array( 'size' => 32 ) ) ),
			);
		}
	}

	$payload = array(
		'v' => $data['v'],
		't' => time(),
		'r' => $positions,
		'u' => (object) $profiles,
	);

	/**
	 * Filters the seen receipts sent to the client.
	 *
	 * @since 1.4.1
	 *
	 * @param array  $payload { v, t, r: [ [ user_id, message_id ] ], u: { user_id: [ name, avatar ] } }.
	 * @param string $room    Room.
	 */
	return apply_filters( 'init_plugin_suite_chat_engine_seen_payload', $payload, $room );
}

/**
 * Read the seen parameters of a /messages request, record the member's position and
 * return the payload to add to the response (or null).
 *
 * @param WP_REST_Request $request   Request.
 * @param string          $room      Room.
 * @param int             $latest_id Newest message id of the room (0 = unknown).
 * @return array|null
 */
function init_plugin_suite_chat_engine_seen_handle_request( $request, $room, $latest_id ) {
	if ( ! init_plugin_suite_chat_engine_seen_enabled() || ! is_user_logged_in() ) {
		return null;
	}

	$seen_id = absint( $request->get_param( 'seen_id' ) );
	if ( $seen_id > 0 && $latest_id > 0 ) {
		init_plugin_suite_chat_engine_seen_record( $room, get_current_user_id(), $seen_id, $latest_id );
	}

	$client_v = sanitize_key( (string) $request->get_param( 'seen_v' ) );
	$since    = absint( $request->get_param( 'seen_t' ) );

	return init_plugin_suite_chat_engine_seen_payload( $room, $client_v, $since );
}

/**
 * Delete the seen data of every room (used on uninstall and when messages are cleared).
 *
 * @param string|null $room Room, or null for all known rooms.
 * @return void
 */
function init_plugin_suite_chat_engine_seen_clear( $room = null ) {
	$rooms = null === $room ? init_plugin_suite_chat_engine_get_known_rooms() : array( $room );
	foreach ( (array) $rooms as $r ) {
		delete_transient( init_plugin_suite_chat_engine_seen_key( (string) $r ) );
	}
}
