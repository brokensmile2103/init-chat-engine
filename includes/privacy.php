<?php
/**
 * Personal data export and erasure (Tools → Export Personal Data / Erase Personal Data).
 *
 * Export: the member's chat messages (room, time, name, text, IP address, browser) and the
 * chat bans placed on their account.
 *
 * Erase (each part can be changed with the 'init_plugin_suite_chat_engine_privacy_erase_mode' filter):
 * - Messages are anonymized: the text stays so conversations still make sense, but the
 *   account link, name, IP address and browser are removed (like WordPress comments).
 *   Can be switched to 'delete' or 'retain'.
 * - The member is removed from the "Seen by" lists.
 * - Bans are kept, so erasing data cannot be used to lift a ban. Can be switched to 'delete'.
 *
 * Guest messages are not linked to an email address, so they cannot be found by these tools.
 *
 * @package Init_Chat_Engine
 * @since   1.4.2
 */

defined( 'ABSPATH' ) || exit;

// ==========================
// Helpers
// ==========================

/**
 * Rows handled per page of the export or the erasure.
 *
 * @since 1.4.2
 *
 * @return int
 */
function init_plugin_suite_chat_engine_privacy_per_page() {
	/**
	 * Filters the chat messages exported or erased per page.
	 *
	 * @since 1.4.2
	 *
	 * @param int $per_page Default 500.
	 */
	return max( 50, min( 5000, (int) apply_filters( 'init_plugin_suite_chat_engine_privacy_per_page', 500 ) ) );
}

/**
 * User ID of an email address, or 0.
 *
 * @since 1.4.2
 *
 * @param string $email_address Email address of the request.
 * @return int
 */
function init_plugin_suite_chat_engine_privacy_user_id( $email_address ) {
	$user = get_user_by( 'email', (string) $email_address );
	return $user ? (int) $user->ID : 0;
}

/**
 * Keep only the name / value pairs that have a value.
 *
 * @since 1.4.2
 *
 * @param array $pairs Label => value.
 * @return array[] Items of an export group.
 */
function init_plugin_suite_chat_engine_privacy_pairs( array $pairs ) {
	$data = array();
	foreach ( $pairs as $name => $value ) {
		$value = is_scalar( $value ) ? trim( (string) $value ) : '';
		if ( '' !== $value ) {
			$data[] = array(
				'name'  => (string) $name,
				'value' => $value,
			);
		}
	}
	return $data;
}

/**
 * Date and time of a MySQL datetime, in the site's format.
 *
 * @since 1.4.2
 *
 * @param string|null $datetime Y-m-d H:i:s.
 * @return string
 */
function init_plugin_suite_chat_engine_privacy_date( $datetime ) {
	if ( empty( $datetime ) ) {
		return '';
	}
	return (string) mysql2date( get_option( 'date_format' ) . ' ' . get_option( 'time_format' ), (string) $datetime );
}

// ==========================
// Exporters
// ==========================

add_filter( 'wp_privacy_personal_data_exporters', 'init_plugin_suite_chat_engine_register_privacy_exporters' );

/**
 * Register the exporters.
 *
 * @since 1.4.2
 *
 * @param array $exporters Exporters.
 * @return array
 */
function init_plugin_suite_chat_engine_register_privacy_exporters( $exporters ) {
	$exporters['init-chat-engine-messages'] = array(
		'exporter_friendly_name' => __( 'Init Chat Engine: chat messages', 'init-chat-engine' ),
		'callback'               => 'init_plugin_suite_chat_engine_privacy_export_messages',
	);
	$exporters['init-chat-engine-bans']     = array(
		'exporter_friendly_name' => __( 'Init Chat Engine: chat bans', 'init-chat-engine' ),
		'callback'               => 'init_plugin_suite_chat_engine_privacy_export_bans',
	);

	return $exporters;
}

/**
 * Export the member's chat messages, one page at a time.
 *
 * @since 1.4.2
 *
 * @param string $email_address Email address.
 * @param int    $page          Page.
 * @return array
 */
function init_plugin_suite_chat_engine_privacy_export_messages( $email_address, $page = 1 ) {
	global $wpdb;

	$user_id = init_plugin_suite_chat_engine_privacy_user_id( $email_address );
	if ( ! $user_id ) {
		return array(
			'data' => array(),
			'done' => true,
		);
	}

	$per_page = init_plugin_suite_chat_engine_privacy_per_page();
	$offset   = ( max( 1, (int) $page ) - 1 ) * $per_page;

	// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching -- Admin export, one page at a time.
	$rows = $wpdb->get_results(
		$wpdb->prepare(
			"SELECT id, display_name, message, created_at, is_deleted, ip_address, user_agent, room
			FROM `{$wpdb->prefix}init_chatbox_msgs`
			WHERE user_id = %d
			ORDER BY id ASC
			LIMIT %d OFFSET %d",
			$user_id,
			$per_page,
			$offset
		),
		ARRAY_A
	);
	$rows = is_array( $rows ) ? $rows : array();

	$data = array();
	foreach ( $rows as $row ) {
		$data[] = array(
			'group_id'          => 'init-chat-engine-messages',
			'group_label'       => __( 'Chat messages', 'init-chat-engine' ),
			'group_description' => __( 'Messages you sent in the site chat.', 'init-chat-engine' ),
			'item_id'           => 'init-chat-message-' . (int) $row['id'],
			'data'              => init_plugin_suite_chat_engine_privacy_pairs(
				array(
					__( 'Room', 'init-chat-engine' )       => init_plugin_suite_chat_engine_room_label( (string) $row['room'] ),
					__( 'Date', 'init-chat-engine' )       => init_plugin_suite_chat_engine_privacy_date( $row['created_at'] ),
					__( 'Display name', 'init-chat-engine' ) => $row['display_name'],
					__( 'Message', 'init-chat-engine' )    => $row['message'],
					__( 'Status', 'init-chat-engine' )     => (int) $row['is_deleted'] ? __( 'Hidden by a moderator', 'init-chat-engine' ) : '',
					__( 'IP address', 'init-chat-engine' ) => $row['ip_address'],
					__( 'Browser', 'init-chat-engine' )    => $row['user_agent'],
				)
			),
		);
	}

	return array(
		'data' => $data,
		'done' => count( $rows ) < $per_page,
	);
}

/**
 * Export the chat bans placed on the member's account.
 *
 * @since 1.4.2
 *
 * @param string $email_address Email address.
 * @param int    $page          Page.
 * @return array
 */
function init_plugin_suite_chat_engine_privacy_export_bans( $email_address, $page = 1 ) { // phpcs:ignore Generic.CodeAnalysis.UnusedFunctionParameter.FoundAfterLastUsed -- Signature of WordPress exporters.
	global $wpdb;

	$user_id = init_plugin_suite_chat_engine_privacy_user_id( $email_address );
	if ( ! $user_id ) {
		return array(
			'data' => array(),
			'done' => true,
		);
	}

	// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching -- Admin export, a handful of rows.
	$rows = $wpdb->get_results(
		$wpdb->prepare(
			"SELECT id, ip_address, display_name, reason, banned_at, expires_at, is_active
			FROM `{$wpdb->prefix}init_chatbox_banned`
			WHERE user_id = %d
			ORDER BY id ASC",
			$user_id
		),
		ARRAY_A
	);

	$data = array();
	foreach ( (array) $rows as $row ) {
		$data[] = array(
			'group_id'          => 'init-chat-engine-bans',
			'group_label'       => __( 'Chat bans', 'init-chat-engine' ),
			'group_description' => __( 'Times your account was banned from the site chat.', 'init-chat-engine' ),
			'item_id'           => 'init-chat-ban-' . (int) $row['id'],
			'data'              => init_plugin_suite_chat_engine_privacy_pairs(
				array(
					__( 'Banned on', 'init-chat-engine' )  => init_plugin_suite_chat_engine_privacy_date( $row['banned_at'] ),
					__( 'Expires', 'init-chat-engine' )    => $row['expires_at'] ? init_plugin_suite_chat_engine_privacy_date( $row['expires_at'] ) : __( 'Never', 'init-chat-engine' ),
					__( 'Status', 'init-chat-engine' )     => (int) $row['is_active'] ? __( 'Active', 'init-chat-engine' ) : __( 'Lifted', 'init-chat-engine' ),
					__( 'Reason', 'init-chat-engine' )     => $row['reason'],
					__( 'Display name', 'init-chat-engine' ) => $row['display_name'],
					__( 'IP address', 'init-chat-engine' ) => $row['ip_address'],
				)
			),
		);
	}

	return array(
		'data' => $data,
		'done' => true,
	);
}

// ==========================
// Eraser
// ==========================

add_filter( 'wp_privacy_personal_data_erasers', 'init_plugin_suite_chat_engine_register_privacy_eraser' );

/**
 * Register the eraser.
 *
 * @since 1.4.2
 *
 * @param array $erasers Erasers.
 * @return array
 */
function init_plugin_suite_chat_engine_register_privacy_eraser( $erasers ) {
	$erasers['init-chat-engine'] = array(
		'eraser_friendly_name' => __( 'Init Chat Engine', 'init-chat-engine' ),
		'callback'             => 'init_plugin_suite_chat_engine_privacy_erase',
	);
	return $erasers;
}

/**
 * How one part of the member's data is erased.
 *
 * @since 1.4.2
 *
 * @param string $part 'messages' (anonymize | delete | retain) or 'bans' (retain | delete).
 * @return string
 */
function init_plugin_suite_chat_engine_privacy_erase_mode( $part ) {
	$defaults = array(
		'messages' => 'anonymize',
		'bans'     => 'retain',
	);
	$allowed  = array(
		'messages' => array( 'anonymize', 'delete', 'retain' ),
		'bans'     => array( 'retain', 'delete' ),
	);

	if ( ! isset( $defaults[ $part ] ) ) {
		return 'retain';
	}

	/**
	 * Filters how one part of a member's chat data is erased by Tools → Erase Personal Data
	 * (and when the account is deleted).
	 *
	 * @since 1.4.2
	 *
	 * @param string $mode Default mode of the part.
	 * @param string $part 'messages' or 'bans'.
	 */
	$mode = (string) apply_filters( 'init_plugin_suite_chat_engine_privacy_erase_mode', $defaults[ $part ], $part );

	return in_array( $mode, $allowed[ $part ], true ) ? $mode : $defaults[ $part ];
}

/**
 * Name shown on anonymized messages.
 *
 * @since 1.4.2
 *
 * @return string
 */
function init_plugin_suite_chat_engine_privacy_anonymous_name() {
	return __( 'Anonymous', 'init-chat-engine' );
}

/**
 * Anonymize or delete one batch of a member's messages.
 *
 * The rows handled leave the "user_id = X" set, so the next batch always starts from the top.
 *
 * @since 1.4.2
 *
 * @param int    $user_id User ID.
 * @param string $mode    'anonymize' or 'delete'.
 * @param int    $limit   Rows per batch.
 * @return array { count:int, rooms:string[], ids:int[] } Rows changed.
 */
function init_plugin_suite_chat_engine_privacy_erase_messages_batch( $user_id, $mode, $limit ) {
	global $wpdb;

	// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching -- Erasure, one batch at a time.
	$rows = $wpdb->get_results(
		$wpdb->prepare(
			"SELECT id, room FROM `{$wpdb->prefix}init_chatbox_msgs` WHERE user_id = %d ORDER BY id ASC LIMIT %d",
			(int) $user_id,
			(int) $limit
		),
		ARRAY_A
	);

	$ids   = array_map( 'intval', wp_list_pluck( (array) $rows, 'id' ) );
	$rooms = array_values( array_unique( array_map( 'strval', wp_list_pluck( (array) $rows, 'room' ) ) ) );

	if ( ! $ids ) {
		return array(
			'count' => 0,
			'rooms' => array(),
			'ids'   => array(),
		);
	}

	$placeholders = implode( ', ', array_fill( 0, count( $ids ), '%d' ) );

	// phpcs:disable WordPress.DB.PreparedSQL.InterpolatedNotPrepared, WordPress.DB.PreparedSQLPlaceholders.UnfinishedPrepare -- $placeholders only holds '%d' built here; the values are bound by prepare().
	if ( 'delete' === $mode ) {
		// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		$count = $wpdb->query( $wpdb->prepare( "DELETE FROM `{$wpdb->prefix}init_chatbox_msgs` WHERE id IN ( {$placeholders} )", $ids ) );
	} else {
		// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		$count = $wpdb->query(
			$wpdb->prepare(
				"UPDATE `{$wpdb->prefix}init_chatbox_msgs` SET user_id = NULL, display_name = %s, ip_address = NULL, user_agent = NULL WHERE id IN ( {$placeholders} )",
				array_merge( array( init_plugin_suite_chat_engine_privacy_anonymous_name() ), $ids )
			)
		);
	}
	// phpcs:enable WordPress.DB.PreparedSQL.InterpolatedNotPrepared, WordPress.DB.PreparedSQLPlaceholders.UnfinishedPrepare

	return array(
		'count' => (int) $count,
		'rooms' => $rooms,
		'ids'   => $ids,
	);
}

/**
 * Update the pinned message of the rooms touched by an erasure: removed when its message was
 * deleted, refreshed without the name when it was anonymized (the pin is a saved copy).
 *
 * @since 1.4.2
 *
 * @param string[] $rooms Rooms touched.
 * @param int[]    $ids   Messages changed.
 * @param string   $mode  'anonymize' or 'delete'.
 * @return void
 */
function init_plugin_suite_chat_engine_privacy_fix_pins( array $rooms, array $ids, $mode ) {
	foreach ( $rooms as $room ) {
		$room      = (string) $room;
		$pinned_id = (int) init_plugin_suite_chat_engine_get_stat( init_plugin_suite_chat_engine_room_key( 'pinned_message_id', $room ), 0 );

		if ( $pinned_id <= 0 || ! in_array( $pinned_id, $ids, true ) ) {
			continue;
		}

		$snapshot_key = init_plugin_suite_chat_engine_room_key( 'pinned_message_snapshot', $room );

		if ( 'delete' === $mode ) {
			init_plugin_suite_chat_engine_update_stat( init_plugin_suite_chat_engine_room_key( 'pinned_message_id', $room ), '' );
			init_plugin_suite_chat_engine_update_stat( $snapshot_key, '' );
		} else {
			$snapshot = json_decode( (string) init_plugin_suite_chat_engine_get_stat( $snapshot_key, '' ), true );
			if ( is_array( $snapshot ) ) {
				$snapshot['user_id']      = null;
				$snapshot['display_name'] = init_plugin_suite_chat_engine_privacy_anonymous_name();
				init_plugin_suite_chat_engine_update_stat( $snapshot_key, wp_json_encode( $snapshot ) );
			}
		}

		wp_cache_delete( init_plugin_suite_chat_engine_room_key( 'pinned_message', $room ), 'init_chat_engine' );
		init_plugin_suite_chat_engine_clear_frontend_message_cache( $room );
	}
}

/**
 * Remove a member from the "Seen by" list of every room.
 *
 * @since 1.4.2
 *
 * @param int $user_id User ID.
 * @return bool Whether the member was in a list.
 */
function init_plugin_suite_chat_engine_privacy_forget_seen( $user_id ) {
	$user_id = (int) $user_id;
	$found   = false;

	foreach ( init_plugin_suite_chat_engine_get_known_rooms() as $room ) {
		$key  = init_plugin_suite_chat_engine_seen_key( $room );
		$data = get_transient( $key );

		if ( ! is_array( $data ) || ! isset( $data['r'] ) || ! is_array( $data['r'] ) || ! isset( $data['r'][ $user_id ] ) ) {
			continue;
		}

		unset( $data['r'][ $user_id ] );
		$data['v'] = init_plugin_suite_chat_engine_seen_version( $data['r'] );
		$found     = true;

		if ( $data['r'] ) {
			$conf = init_plugin_suite_chat_engine_seen_config();
			set_transient( $key, $data, $conf['keep'] );
		} else {
			delete_transient( $key );
		}
	}

	return $found;
}

/**
 * Erase the member's chat data.
 *
 * @since 1.4.2
 *
 * @param string $email_address Email address.
 * @param int    $page          Page.
 * @return array
 */
function init_plugin_suite_chat_engine_privacy_erase( $email_address, $page = 1 ) {
	global $wpdb;

	$out = array(
		'items_removed'  => false,
		'items_retained' => false,
		'messages'       => array(),
		'done'           => true,
	);

	$user_id = init_plugin_suite_chat_engine_privacy_user_id( $email_address );
	if ( ! $user_id ) {
		return $out;
	}

	// Messages: one batch per page, so members with many messages do not time out.
	$mode = init_plugin_suite_chat_engine_privacy_erase_mode( 'messages' );

	if ( 'retain' === $mode ) {
		// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		$has = (int) $wpdb->get_var( $wpdb->prepare( "SELECT COUNT(*) FROM `{$wpdb->prefix}init_chatbox_msgs` WHERE user_id = %d", $user_id ) );
		if ( $has ) {
			$out['items_retained'] = true;
			$out['messages'][]     = __( 'Chat messages were kept, as set by the site.', 'init-chat-engine' );
		}
	} else {
		$per_page = init_plugin_suite_chat_engine_privacy_per_page();
		$batch    = init_plugin_suite_chat_engine_privacy_erase_messages_batch( $user_id, $mode, $per_page );

		if ( $batch['count'] > 0 ) {
			$out['items_removed'] = true;
			init_plugin_suite_chat_engine_privacy_fix_pins( $batch['rooms'], $batch['ids'], $mode );
			init_plugin_suite_chat_engine_clear_message_cache();
		}

		// A full batch: there may be more, come back for the next page.
		if ( count( $batch['ids'] ) >= $per_page ) {
			$out['done'] = false;
			return $out;
		}

		// Last page: say what happened once (a 0-row page only follows full batches).
		if ( $batch['count'] > 0 || (int) $page > 1 ) {
			$out['messages'][] = 'delete' === $mode
				? __( 'Chat messages were deleted.', 'init-chat-engine' )
				: __( 'Chat messages were kept without your name, IP address or browser, so conversations still make sense.', 'init-chat-engine' );
		}
	}

	// "Seen by" lists.
	if ( init_plugin_suite_chat_engine_privacy_forget_seen( $user_id ) ) {
		$out['items_removed'] = true;
	}

	// Bans.
	// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
	$bans = (int) $wpdb->get_var( $wpdb->prepare( "SELECT COUNT(*) FROM `{$wpdb->prefix}init_chatbox_banned` WHERE user_id = %d", $user_id ) );
	if ( $bans ) {
		if ( 'delete' === init_plugin_suite_chat_engine_privacy_erase_mode( 'bans' ) ) {
			// phpcs:ignore WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
			$wpdb->delete( $wpdb->prefix . 'init_chatbox_banned', array( 'user_id' => $user_id ), array( '%d' ) );
			$out['items_removed'] = true;
		} else {
			$out['items_retained'] = true;
			$out['messages'][]     = __( 'Chat bans on the account were kept, so a ban cannot be lifted by erasing data.', 'init-chat-engine' );
		}
	}

	return $out;
}

// ==========================
// Deleted accounts
// ==========================

add_action( 'deleted_user', 'init_plugin_suite_chat_engine_privacy_deleted_user' );

/**
 * When an account is deleted, its messages are anonymized (or deleted / kept, as set by the
 * 'init_plugin_suite_chat_engine_privacy_erase_mode' filter) and it leaves the "Seen by" lists.
 * Before 1.4.2 the messages kept pointing to the deleted account. Bans are kept.
 *
 * @since 1.4.2
 *
 * @param int $user_id User ID.
 * @return void
 */
function init_plugin_suite_chat_engine_privacy_deleted_user( $user_id ) {
	// Multisite: the user may only have been removed from this site.
	if ( get_userdata( (int) $user_id ) ) {
		return;
	}

	$mode = init_plugin_suite_chat_engine_privacy_erase_mode( 'messages' );
	if ( 'retain' !== $mode ) {
		$changed = false;
		// Bounded loop: very large histories finish on the next account action (or the eraser).
		for ( $i = 0; $i < 20; $i++ ) {
			$batch = init_plugin_suite_chat_engine_privacy_erase_messages_batch( (int) $user_id, $mode, 1000 );
			if ( ! $batch['count'] ) {
				break;
			}
			$changed = true;
			init_plugin_suite_chat_engine_privacy_fix_pins( $batch['rooms'], $batch['ids'], $mode );
		}
		if ( $changed ) {
			init_plugin_suite_chat_engine_clear_message_cache();
		}
	}

	init_plugin_suite_chat_engine_privacy_forget_seen( (int) $user_id );
}

// ==========================
// Privacy policy
// ==========================

add_action( 'admin_init', 'init_plugin_suite_chat_engine_privacy_policy_content' );

/**
 * Suggested text for the site's privacy policy (Settings → Privacy → Policy Guide).
 *
 * @since 1.4.2
 *
 * @return void
 */
function init_plugin_suite_chat_engine_privacy_policy_content() {
	if ( ! function_exists( 'wp_add_privacy_policy_content' ) ) {
		return;
	}

	$content  = '<p class="privacy-policy-tutorial">' . esc_html__( 'Init Chat Engine stores the following data about people who use the site chat. Adjust the text to match your settings (guest messages, seen receipts).', 'init-chat-engine' ) . '</p>';
	$content .= '<p>' . esc_html__( 'When you send a message in the chat, we store the message, the name shown with it, the time, your IP address and your browser, to show the conversation and to protect the chat from spam and abuse. If you are logged in, the message is linked to your account and the chat may show other members that you have read the latest messages. If a moderator bans you from the chat, we keep the ban, its reason and your IP address.', 'init-chat-engine' ) . '</p>';
	$content .= '<p>' . esc_html__( 'Logged-in members can ask us to export or erase this data. When it is erased, your messages stay in the conversation without your name, account, IP address or browser. Messages sent as a guest are not linked to an email address, so we cannot find them for you.', 'init-chat-engine' ) . '</p>';

	wp_add_privacy_policy_content( 'Init Chat Engine', wp_kses_post( $content ) );
}
