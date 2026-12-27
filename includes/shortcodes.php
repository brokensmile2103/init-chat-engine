<?php
/**
 * Shortcodes: [init_chatbox] and [init_chat_stats].
 *
 * @package Init_Chat_Engine
 */

defined( 'ABSPATH' ) || exit;

/**
 * Register the [init_chatbox] shortcode
 */
add_shortcode( 'init_chatbox', 'init_plugin_suite_chat_engine_render_shortcode' );

/**
 * Render the [init_chatbox] shortcode.
 *
 * @param array  $atts    Shortcode attributes.
 * @param string $content Enclosed content (required by add_shortcode() callback signature, unused here).
 * @return string
 */
function init_plugin_suite_chat_engine_render_shortcode( $atts = array(), $content = null ) { // phpcs:ignore Generic.CodeAnalysis.UnusedFunctionParameter.FoundAfterLastUsed -- $content required by add_shortcode() callback signature.
	// Parse shortcode attributes - REMOVED max_height.
	$atts = shortcode_atts(
		array(
			'height'          => '',
			'width'           => '',
			'theme'           => 'default',
			'show_avatars'    => '',
			'show_timestamps' => '',
			'title'           => '',
			'class'           => '',
			'id'              => '',
			'room'            => '',
			'allow_guests'    => '',
			'max_messages'    => '',
		),
		$atts,
		'init_chatbox'
	);

	// Tên theme được ghép vào đường dẫn file (template + CSS) nên chỉ cho phép
	// chữ, số, "-" và "_" - chặn path traversal kiểu theme="../../..".
	$atts['theme'] = init_plugin_suite_chat_engine_sanitize_theme_name( $atts['theme'] );

	// Phòng chat (1.3.9): bỏ trống = phòng mặc định (khung chat chung như trước).
	$atts['room'] = init_plugin_suite_chat_engine_sanitize_room( $atts['room'] );
	init_plugin_suite_chat_engine_register_room_from_shortcode( $atts );

	ob_start();

	// Enqueue assets.
	init_plugin_suite_chat_engine_enqueue_assets( $atts );

	// Check for theme template override.
	$theme_template = '';
	if ( 'default' !== $atts['theme'] ) {
		$theme_template = locate_template( "init-chat-engine/themes/{$atts['theme']}/chatbox.php" );
	}

	// Check for general template override.
	$override = locate_template( 'init-chat-engine/chatbox.php' );

	if ( $theme_template ) {
		include $theme_template;
	} elseif ( $override ) {
		include $override;
	} else {
		include INIT_PLUGIN_SUITE_CHAT_ENGINE_TEMPLATES_PATH . 'chatbox.php';
	}

	return ob_get_clean();
}

/**
 * Ghi nhận phòng + cấu hình riêng (allow_guests / max_messages) từ shortcode.
 *
 * Chỉ ghi khi shortcode được render ở ngữ cảnh đáng tin cậy: nội dung đã xuất bản
 * (hoặc template/widget của theme), không phải bản xem trước. Nhờ vậy cộng tác viên
 * (Contributor) không thể dùng bản nháp / preview để tự đổi quyền khách hay giới
 * hạn tin nhắn của 1 phòng đang chạy.
 *
 * @param array $atts Parsed shortcode attributes (room đã sanitize).
 * @return void
 */
function init_plugin_suite_chat_engine_register_room_from_shortcode( $atts ) {
	if ( is_admin() || is_preview() || ( defined( 'REST_REQUEST' ) && REST_REQUEST ) ) {
		return;
	}

	$post = get_post();
	if ( $post && 'publish' !== get_post_status( $post ) ) {
		return;
	}

	$allow_guests = '';
	if ( '' !== (string) $atts['allow_guests'] ) {
		$allow_guests = filter_var( $atts['allow_guests'], FILTER_VALIDATE_BOOLEAN ) ? '1' : '0';
	}

	$max_messages = absint( $atts['max_messages'] );
	if ( $max_messages > 0 ) {
		$max_messages = max( 10, min( 10000, $max_messages ) );
	}

	init_plugin_suite_chat_engine_register_room(
		$atts['room'],
		array(
			'allow_guests' => $allow_guests,
			'max_messages' => $max_messages,
		)
	);
}

/**
 * Sanitize a chatbox theme name used to build template/CSS file paths.
 *
 * @param string $theme Raw theme name from shortcode attributes.
 * @return string Safe theme name, or 'default' when nothing valid remains.
 */
function init_plugin_suite_chat_engine_sanitize_theme_name( $theme ) {
	$theme = preg_replace( '/[^A-Za-z0-9_-]/', '', (string) $theme );

	return '' !== $theme ? $theme : 'default';
}

/**
 * Enqueue assets with enhanced options
 *
 * @param array $atts Shortcode attributes.
 * @return void
 */
function init_plugin_suite_chat_engine_enqueue_assets( $atts = array() ) {
	// Get all settings from different groups.
	$settings = init_plugin_suite_chat_engine_get_all_settings();

	// Hàm này có thể được gọi trực tiếp từ theme (không qua shortcode) nên vẫn
	// sanitize lại tên theme trước khi ghép vào đường dẫn file CSS.
	if ( isset( $atts['theme'] ) ) {
		$atts['theme'] = init_plugin_suite_chat_engine_sanitize_theme_name( $atts['theme'] );
	}

	// Enqueue CSS.
	if ( empty( $settings['disable_css'] ) ) {
		wp_enqueue_style(
			'init-chat-engine-style',
			INIT_PLUGIN_SUITE_CHAT_ENGINE_ASSETS_URL . 'css/style.css',
			array(),
			INIT_PLUGIN_SUITE_CHAT_ENGINE_VERSION
		);

		// Theme-specific CSS.
		if ( ! empty( $atts['theme'] ) && 'default' !== $atts['theme'] ) {
			$theme_css = INIT_PLUGIN_SUITE_CHAT_ENGINE_ASSETS_URL . "css/themes/{$atts['theme']}.css";
			if ( file_exists( INIT_PLUGIN_SUITE_CHAT_ENGINE_ASSETS_PATH . "css/themes/{$atts['theme']}.css" ) ) {
				wp_enqueue_style(
					"init-chat-engine-theme-{$atts['theme']}",
					$theme_css,
					array( 'init-chat-engine-style' ),
					INIT_PLUGIN_SUITE_CHAT_ENGINE_VERSION
				);
			}
		}

		// Custom CSS.
		if ( ! empty( $settings['custom_css'] ) ) {
			// Chống XSS: bỏ mọi thẻ HTML và vô hiệu hóa chuỗi "</" để CSS không thể
			// tự đóng thẻ <style>. Trước 1.3.8 dùng esc_html() - an toàn nhưng làm
			// hỏng CSS hợp lệ (">" thành "&gt;", dấu nháy thành entity) nên các rule
			// dùng selector con ">" hay content: "..." / font-family "..." bị bỏ qua.
			$safe_css = str_replace( '</', '<\\/', wp_strip_all_tags( $settings['custom_css'] ) );
			wp_add_inline_style( 'init-chat-engine-style', $safe_css );
		}
	}

	// Enqueue JavaScript.
	wp_enqueue_script(
		'init-chat-engine',
		INIT_PLUGIN_SUITE_CHAT_ENGINE_ASSETS_URL . 'js/chat.js',
		array(),
		INIT_PLUGIN_SUITE_CHAT_ENGINE_VERSION,
		true
	);

	// Prepare localized data.
	$site_icon_url = function_exists( 'get_site_icon_url' ) ? get_site_icon_url() : '';
	$current_user  = wp_get_current_user();
	$room          = isset( $atts['room'] ) ? init_plugin_suite_chat_engine_sanitize_room( $atts['room'] ) : '';
	$room_config   = init_plugin_suite_chat_engine_get_room_config( $room );

	// Override settings with shortcode attributes if provided.
	// 1.4.5: chưa lưu Settings lần nào thì mặc định bật, đúng như form Settings hiển thị.
	$show_avatars = ! empty( $atts['show_avatars'] ) ?
		filter_var( $atts['show_avatars'], FILTER_VALIDATE_BOOLEAN ) :
		! empty( init_plugin_suite_chat_engine_get_setting( 'show_avatars', 1 ) );

	$show_timestamps = ! empty( $atts['show_timestamps'] ) ?
		filter_var( $atts['show_timestamps'], FILTER_VALIDATE_BOOLEAN ) :
		! empty( init_plugin_suite_chat_engine_get_setting( 'show_timestamps', 1 ) );

	$localized_data = array(
		'rest_url'             => rest_url( INIT_PLUGIN_SUITE_CHAT_ENGINE_NAMESPACE . '/messages' ),
		'send_url'             => rest_url( INIT_PLUGIN_SUITE_CHAT_ENGINE_NAMESPACE . '/send' ),
		'nonce'                => wp_create_nonce( 'wp_rest' ),
		'ajax_url'             => admin_url( 'admin-ajax.php', 'relative' ),
		'current_user'         => $current_user->exists() ? $current_user->display_name : '',
		'current_user_id'      => $current_user->exists() ? $current_user->ID : 0,
		'user_avatar'          => $current_user->exists() ? get_avatar_url( $current_user->ID, array( 'size' => 64 ) ) : '',
		'allow_guests'         => $room_config['allow_guests'],
		'room'                 => $room,
		'room_token'           => init_plugin_suite_chat_engine_get_room_token( $room ),
		'enable_notifications' => ! empty( $settings['enable_notifications'] ),
		'enable_sounds'        => ! empty( $settings['enable_sounds'] ),
		'show_avatars'         => $show_avatars,
		'show_timestamps'      => $show_timestamps,
		'max_message_length'   => isset( $settings['max_message_length'] ) ? (int) $settings['max_message_length'] : 500,
		'rate_limit'           => (int) init_plugin_suite_chat_engine_get_setting( 'rate_limit', 60 ),
		'is_admin'             => current_user_can( 'manage_options' ),
		'favicon'              => esc_url( $site_icon_url ),
		'theme'                => ! empty( $atts['theme'] ) ? sanitize_text_field( $atts['theme'] ) : 'default',
		// 1.4.1 "Người đã xem": chỉ bật cho thành viên đã đăng nhập.
		'seen'                 => array(
			'enabled'     => $current_user->exists() && init_plugin_suite_chat_engine_seen_enabled(),
			'max_avatars' => init_plugin_suite_chat_engine_seen_config()['max_avatars'],
		),
		'shortcode_atts'       => array(
			'height' => ! empty( $atts['height'] ) ? sanitize_text_field( $atts['height'] ) : '',
			'width'  => ! empty( $atts['width'] ) ? sanitize_text_field( $atts['width'] ) : '',
			'title'  => ! empty( $atts['title'] ) ? sanitize_text_field( $atts['title'] ) : '',
			'class'  => ! empty( $atts['class'] ) ? sanitize_text_field( $atts['class'] ) : '',
			'id'     => ! empty( $atts['id'] ) ? sanitize_text_field( $atts['id'] ) : '',
		),
		'i18n'                 => array(
			'empty_message'       => __( 'No messages yet. Be the first to chat!', 'init-chat-engine' ),
			'missing_name'        => __( 'Display name is required.', 'init-chat-engine' ),
			'name_too_long'       => __( 'Name is too long (max 50 characters).', 'init-chat-engine' ),
			'send_failed'         => __( 'Failed to send message.', 'init-chat-engine' ),
			'network_error'       => __( 'Network error.', 'init-chat-engine' ),
			'new_message'         => __( 'New messages', 'init-chat-engine' ),
			'new_message_title'   => __( 'New message in the chat!', 'init-chat-engine' ),
			'now'                 => __( 'now', 'init-chat-engine' ),
			'banned_message'      => __( 'You have been banned from the chat.', 'init-chat-engine' ),
			'message_too_long'    => __( 'Message is too long.', 'init-chat-engine' ),
			'rate_limit_exceeded' => __( 'You are sending messages too quickly. Please slow down.', 'init-chat-engine' ),
			'message_blocked'     => __( 'Your message contains blocked words.', 'init-chat-engine' ),
			'typing'              => __( 'is typing...', 'init-chat-engine' ),
			'online'              => __( 'Online', 'init-chat-engine' ),
			'offline'             => __( 'Offline', 'init-chat-engine' ),
			'load_more'           => __( 'Load more messages', 'init-chat-engine' ),
			'loading'             => __( 'Loading...', 'init-chat-engine' ),
			'connection_lost'     => __( 'Connection lost. Trying to reconnect...', 'init-chat-engine' ),
			'connected'           => __( 'Connected', 'init-chat-engine' ),
			'unit_minutes'        => __( 'minutes', 'init-chat-engine' ),
			'unit_hours'          => __( 'hours', 'init-chat-engine' ),
			'unit_days'           => __( 'days', 'init-chat-engine' ),
			'unit_weeks'          => __( 'weeks', 'init-chat-engine' ),
			'unit_months'         => __( 'months', 'init-chat-engine' ),
			'unit_years'          => __( 'years', 'init-chat-engine' ),
			'pinned_label'        => __( 'Pinned message', 'init-chat-engine' ),
			'pinned_unpin'        => __( 'Unpin', 'init-chat-engine' ),
			'pin_action'          => __( 'Pin', 'init-chat-engine' ),
			'unpin_action'        => __( 'Unpin', 'init-chat-engine' ),
			'pin_this_message'    => __( 'Pin this message', 'init-chat-engine' ),
			'unpin_this_message'  => __( 'Unpin this message', 'init-chat-engine' ),
			'pin_failed'          => __( 'Could not pin message. Please try again.', 'init-chat-engine' ),
			'unpin_failed'        => __( 'Could not unpin message. Please try again.', 'init-chat-engine' ),
			'pin_not_loaded'      => __( 'Pinned message is not loaded yet. Scroll up to load history.', 'init-chat-engine' ),
			'pin_connect_error'   => __( 'Connection error while pinning.', 'init-chat-engine' ),
			'unpin_connect_error' => __( 'Connection error while unpinning.', 'init-chat-engine' ),
			/* translators: %s: list of names */
			'seen_by'             => __( 'Seen by %s', 'init-chat-engine' ),
			/* translators: 1: list of names, 2: number of other people */
			'seen_and_others'     => __( '%1$s and %2$s others', 'init-chat-engine' ),
		),
	);

	wp_localize_script( 'init-chat-engine', 'InitChatEngineData', $localized_data );
}

/**
 * Render banned message - FIXED TIMEZONE
 *
 * @param array $ban_info Ban record for the current user.
 * @return string Rendered HTML markup.
 */
function init_plugin_suite_chat_engine_render_banned_message( $ban_info ) {
	ob_start();
	?>
	<div class="init-chatbox-wrapper init-chatbox-banned">
		<div class="init-chatbox-ban-notice">
			<div class="init-chatbox-ban-icon">🚫</div>
			<div class="init-chatbox-ban-content">
				<h4><?php esc_html_e( 'Access Restricted', 'init-chat-engine' ); ?></h4>
				<p><?php esc_html_e( 'You have been banned from participating in the chat.', 'init-chat-engine' ); ?></p>
				
				<?php if ( ! empty( $ban_info->reason ) ) : ?>
					<p><strong><?php esc_html_e( 'Reason:', 'init-chat-engine' ); ?></strong> <?php echo esc_html( $ban_info->reason ); ?></p>
				<?php endif; ?>
				
				<?php if ( ! empty( $ban_info->expires_at ) ) : ?>
					<?php
					// FIX: Vì expires_at đã lưu theo WordPress timezone rồi
					// Nên chỉ cần format lại, KHÔNG convert timezone nữa.
					$expires_timestamp = strtotime( $ban_info->expires_at );
					$date_format       = get_option( 'date_format' ) . ' ' . get_option( 'time_format' );
					?>
					<p>
						<strong><?php esc_html_e( 'Ban expires:', 'init-chat-engine' ); ?></strong> 
						<?php echo esc_html( date_i18n( $date_format, $expires_timestamp ) ); ?>
					</p>
				<?php else : ?>
					<p><em><?php esc_html_e( 'This ban is permanent.', 'init-chat-engine' ); ?></em></p>
				<?php endif; ?>
				
				<small><?php esc_html_e( 'If you believe this is an error, please contact the site administrator.', 'init-chat-engine' ); ?></small>
			</div>
		</div>
	</div>
	<?php
	return ob_get_clean();
}

/**
 * Register additional shortcodes
 */
add_shortcode( 'init_chat_stats', 'init_plugin_suite_chat_engine_stats_shortcode' );

/**
 * Render the [init_chat_stats] shortcode.
 *
 * @param array $atts Shortcode attributes.
 * @return string
 */
function init_plugin_suite_chat_engine_stats_shortcode( $atts = array() ) {
	$atts = shortcode_atts(
		array(
			'type'   => 'basic', // basic, detailed, chart.
			'period' => '30', // days.
			'show'   => 'messages,users', // comma-separated: messages,users,activity.
			'room'   => '', // để trống = thống kê tất cả các phòng (như trước 1.3.9).
		),
		$atts,
		'init_chat_stats'
	);

	if ( ! current_user_can( 'manage_options' ) && 'basic' !== $atts['type'] ) {
		return '<p>' . esc_html__( 'You do not have permission to view detailed statistics.', 'init-chat-engine' ) . '</p>';
	}

	global $wpdb;

	$show_items  = array_map( 'trim', explode( ',', $atts['show'] ) );
	$period      = absint( $atts['period'] );
	$is_detailed = 'basic' !== $atts['type'];
	$stats_room  = init_plugin_suite_chat_engine_sanitize_room( $atts['room'] );

	// Lọc theo phòng bằng điều kiện "( 1 = %d OR room = %s )": giá trị luôn được bind
	// qua $wpdb->prepare(); khi không truyền room thì vế đầu đúng -> mọi phòng.
	$has_room  = '' !== (string) $atts['room'];
	$all_rooms = $has_room ? 0 : 1;

	// Shortcode này có thể nằm trên trang public (sidebar/footer) và trước đây chạy
	// tới 6 query COUNT(*) cho MỖI lượt xem trang. Gom kết quả vào object cache ngắn
	// hạn (1 phút) - số liệu thống kê không cần chính xác tới từng giây - và chỉ query
	// những số thực sự được hiển thị theo type/show.
	$cache_key = 'stats_shortcode_' . md5( $atts['type'] . '|' . $period . '|' . implode( ',', $show_items ) . '|' . ( $has_room ? 'room:' . $stats_room : 'all' ) );
	$stats     = wp_cache_get( $cache_key, 'init_chat_engine' );

	if ( ! is_array( $stats ) ) {
		$stats = array();

		// phpcs:disable WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching
		if ( in_array( 'messages', $show_items, true ) ) {
			$stats['total_messages'] = (int) $wpdb->get_var( $wpdb->prepare( "SELECT COUNT(*) FROM {$wpdb->prefix}init_chatbox_msgs WHERE is_deleted = 0 AND ( 1 = %d OR room = %s )", $all_rooms, $stats_room ) );

			if ( $is_detailed ) {
				$stats['recent_messages'] = (int) $wpdb->get_var(
					$wpdb->prepare(
						"SELECT COUNT(*) FROM {$wpdb->prefix}init_chatbox_msgs 
                         WHERE is_deleted = 0 AND ( 1 = %d OR room = %s ) AND created_at >= DATE_SUB(NOW(), INTERVAL %d DAY)",
						$all_rooms,
						$stats_room,
						$period
					)
				);
			}
		}

		if ( in_array( 'users', $show_items, true ) ) {
			$stats['total_users'] = (int) $wpdb->get_var( $wpdb->prepare( "SELECT COUNT(DISTINCT user_id) FROM {$wpdb->prefix}init_chatbox_msgs WHERE user_id IS NOT NULL AND is_deleted = 0 AND ( 1 = %d OR room = %s )", $all_rooms, $stats_room ) );

			if ( $is_detailed ) {
				$stats['guest_messages'] = (int) $wpdb->get_var( $wpdb->prepare( "SELECT COUNT(*) FROM {$wpdb->prefix}init_chatbox_msgs WHERE user_id IS NULL AND is_deleted = 0 AND ( 1 = %d OR room = %s )", $all_rooms, $stats_room ) );
			}
		}

		if ( in_array( 'activity', $show_items, true ) && $is_detailed ) {
			$stats['today_messages']     = (int) $wpdb->get_var( $wpdb->prepare( "SELECT COUNT(*) FROM {$wpdb->prefix}init_chatbox_msgs WHERE DATE(created_at) = CURDATE() AND is_deleted = 0 AND ( 1 = %d OR room = %s )", $all_rooms, $stats_room ) );
			$stats['yesterday_messages'] = (int) $wpdb->get_var( $wpdb->prepare( "SELECT COUNT(*) FROM {$wpdb->prefix}init_chatbox_msgs WHERE DATE(created_at) = DATE_SUB(CURDATE(), INTERVAL 1 DAY) AND is_deleted = 0 AND ( 1 = %d OR room = %s )", $all_rooms, $stats_room ) );
		}
		// phpcs:enable WordPress.DB.DirectDatabaseQuery.DirectQuery, WordPress.DB.DirectDatabaseQuery.NoCaching

		wp_cache_set( $cache_key, $stats, 'init_chat_engine', MINUTE_IN_SECONDS );
	}

	ob_start();
	?>
	<div class="init-chat-stats-widget init-chat-stats-<?php echo esc_attr( $atts['type'] ); ?>">
		<?php if ( in_array( 'messages', $show_items, true ) ) : ?>
			<div class="init-chat-stat-item">
				<span class="init-chat-stat-label"><?php esc_html_e( 'Total Messages:', 'init-chat-engine' ); ?></span>
				<span class="init-chat-stat-value"><?php echo esc_html( number_format_i18n( $stats['total_messages'] ) ); ?></span>
				<?php if ( $is_detailed ) : ?>
					<small class="init-chat-stat-detail">
						(<?php echo esc_html( number_format_i18n( $stats['recent_messages'] ) ); ?>
						<?php
						/* translators: %d: number of days */
						printf( esc_html__( 'in last %d days', 'init-chat-engine' ), esc_html( $period ) );
						?>
						)
					</small>
				<?php endif; ?>
			</div>
		<?php endif; ?>
		
		<?php if ( in_array( 'users', $show_items, true ) ) : ?>
			<div class="init-chat-stat-item">
				<span class="init-chat-stat-label"><?php esc_html_e( 'Active Users:', 'init-chat-engine' ); ?></span>
				<span class="init-chat-stat-value"><?php echo esc_html( number_format_i18n( $stats['total_users'] ) ); ?></span>
				<?php if ( $is_detailed ) : ?>
					<small class="init-chat-stat-detail">
						(<?php echo esc_html( number_format_i18n( $stats['guest_messages'] ) ); ?> 
						<?php esc_html_e( 'guest messages', 'init-chat-engine' ); ?>)
					</small>
				<?php endif; ?>
			</div>
		<?php endif; ?>
		
		<?php if ( in_array( 'activity', $show_items, true ) && $is_detailed ) : ?>
			<div class="init-chat-stat-item">
				<span class="init-chat-stat-label"><?php esc_html_e( 'Today:', 'init-chat-engine' ); ?></span>
				<span class="init-chat-stat-value"><?php echo esc_html( number_format_i18n( $stats['today_messages'] ) ); ?></span>
				<small class="init-chat-stat-detail">
					(<?php esc_html_e( 'Yesterday:', 'init-chat-engine' ); ?> <?php echo esc_html( number_format_i18n( $stats['yesterday_messages'] ) ); ?>)
				</small>
			</div>
		<?php endif; ?>
	</div>
	<?php
	return ob_get_clean();
}

/**
 * Return true = cho phép; false = chặn
 * TÔN TRỌNG CÀI ĐẶT HIỆN CÓ:
 * - enable_word_filter (1/0)
 * - blocked_words (textarea, 1 từ/line)
 * - word_filter_exempt_roles (slug)
 *
 * CHỈ BỔ SUNG QUA FILTER (tuỳ chọn):
 * - init_plugin_suite_chat_engine_bypass_filter( bool $bypass, string $message, WP_User $user|null, array $settings )
 * - init_plugin_suite_chat_engine_blocked_words( array $words, array $settings, string $message ) : array
 * - init_plugin_suite_chat_engine_word_filter_strategy( string $strategy, array $settings, string $message ) : 'word'|'substring'|'regex'
 * - init_plugin_suite_chat_engine_word_block_hit( string $hit, string $raw_message, string $strategy ) : action
 *
 * @param string $message Raw message text to check against the word filter.
 * @return bool
 */
function init_plugin_suite_chat_engine_check_message_content( $message ) {
	if ( ! is_string( $message ) ) {
		return false;
	}
	if ( preg_match( '/^\s*$/u', $message ) ) {
		return false;
	}

	$settings = init_plugin_suite_chat_engine_get_all_settings();

	// === 1) BYPASS (cài đặt role exempt + admin)
	$bypass = false;
	$user   = null;

	if ( is_user_logged_in() ) {
		$user = wp_get_current_user();

		if ( user_can( $user, 'manage_options' ) ) {
			$bypass = true;
		} else {
			$user_roles   = array_map( 'strtolower', (array) $user->roles );
			$exempt_roles = array_map( 'strtolower', (array) ( $settings['word_filter_exempt_roles'] ?? array() ) );
			if ( array_intersect( $user_roles, $exempt_roles ) ) {
				$bypass = true;
			}
		}
	}

	// Cho phép bypass thêm bằng code.
	$bypass = (bool) apply_filters( 'init_plugin_suite_chat_engine_bypass_filter', $bypass, $message, $user, $settings );
	if ( $bypass ) {
		return true;
	}

	// === 2) Tôn trọng setting bật / tắt
	if ( empty( $settings['enable_word_filter'] ) ) {
		return true;
	}

	// === 3) Lấy danh sách từ cấm từ setting
	$raw_list            = isset( $settings['blocked_words'] ) ? (string) $settings['blocked_words'] : '';
	$blocked_words_split = preg_split( '/\R/u', $raw_list );
	$blocked_words       = $blocked_words_split ? $blocked_words_split : array();
	$blocked_words       = array_values(
		array_filter(
			array_map( 'trim', $blocked_words ),
			function ( $x ) {
				return '' !== $x && 0 !== strpos( ltrim( $x ), '#' );
			}
		)
	);

	// Cho phép can thiệp vào list.
	$blocked_words = (array) apply_filters( 'init_plugin_suite_chat_engine_blocked_words', $blocked_words, $settings, $message );

	if ( empty( $blocked_words ) ) {
		return true;
	}

	// === 4) Chuẩn hoá Unicode + lower (chỉ dùng cho substring/word)
	$normalize = static function ( $str ) {
		if ( class_exists( '\Normalizer' ) ) {
			$str = \Normalizer::normalize( $str, \Normalizer::FORM_C );
		}
		return function_exists( 'mb_strtolower' ) ? mb_strtolower( $str, 'UTF-8' ) : strtolower( $str );
	};
	$msg_norm  = $normalize( $message );

	// === 5) Chiến lược mặc định: substring (hung hãn)
	$strategy = apply_filters( 'init_plugin_suite_chat_engine_word_filter_strategy', 'substring', $settings, $message );

	foreach ( $blocked_words as $w ) {
		if ( '' === $w ) {
			continue;
		}

		if ( 'regex' === $strategy ) {
			// DÙNG PATTERN THÔ - KHÔNG normalize/lowercase.
			$pattern = $w;
			// phpcs:ignore WordPress.PHP.NoSilencedErrors.Discouraged -- Cố ý validate pattern: admin có thể nhập regex sai trong danh sách từ cấm, cần âm thầm bỏ qua pattern lỗi thay vì để PHP warning làm bẩn log. Kết quả false đã được kiểm tra tường minh ngay bên dưới.
			if ( @preg_match( $pattern, '' ) === false ) {
				continue;
			}
			if ( preg_match( $pattern, $message ) ) { // so trên raw message để giữ nguyên ngữ cảnh regex.
				do_action( 'init_plugin_suite_chat_engine_word_block_hit', $w, $message, 'regex' );
				return false;
			}
		} elseif ( 'word' === $strategy ) {
			$needle = $normalize( $w );
			if ( '' === $needle ) {
				continue;
			}
			$pattern = '/(?<!\pL)' . preg_quote( $needle, '/' ) . '(?!\pL)/u';
			if ( preg_match( $pattern, $msg_norm ) ) {
				do_action( 'init_plugin_suite_chat_engine_word_block_hit', $w, $message, 'word' );
				return false;
			}
		} else { // === default SUBSTRING ===
			$needle = $normalize( $w );
			if ( '' === $needle ) {
				continue;
			}
			if ( function_exists( 'mb_stripos' ) ? mb_stripos( $msg_norm, $needle, 0, 'UTF-8' ) !== false : stripos( $msg_norm, $needle ) !== false ) {
				do_action( 'init_plugin_suite_chat_engine_word_block_hit', $w, $message, 'substring' );
				return false;
			}
		}
	}

	return true;
}

/**
 * Get chatbox container attributes from shortcode - CLEANED UP
 *
 * @param array $atts Shortcode attributes.
 * @return array HTML data-* attributes for the container.
 */
function init_plugin_suite_chat_engine_get_container_attributes( $atts ) {
	$attributes = array();

	if ( ! empty( $atts['id'] ) ) {
		$attributes['id'] = sanitize_text_field( $atts['id'] );
	}

	$classes = array( 'init-chatbox-wrapper' );
	if ( ! empty( $atts['class'] ) ) {
		$classes[] = sanitize_text_field( $atts['class'] );
	}
	if ( ! empty( $atts['theme'] ) && 'default' !== $atts['theme'] ) {
		$classes[] = 'init-chatbox-theme-' . sanitize_text_field( $atts['theme'] );
	}
	$attributes['class'] = implode( ' ', $classes );

	$styles = array();
	if ( ! empty( $atts['width'] ) ) {
		$styles[] = 'width: ' . sanitize_text_field( $atts['width'] );
	}
	if ( ! empty( $atts['height'] ) ) {
		$styles[] = 'height: ' . sanitize_text_field( $atts['height'] );
	}
	// REMOVED max_height from styles too.
	if ( ! empty( $styles ) ) {
		$attributes['style'] = implode( '; ', $styles );
	}

	return $attributes;
}
