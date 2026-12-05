package com.vow.app.ui.screens.matches

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vow.app.data.model.Match
import com.vow.app.ui.theme.VowColors
import com.vow.app.ui.theme.VowShapes
import coil.compose.AsyncImage

@Composable
fun MatchesScreen(
    onMatchClick: (String) -> Unit
) {
    val matches = remember { mutableStateOf<List<Match>>(getMockMatches()) }

    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.Top
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text("Matches", fontSize = 24.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
        }

        if (matches.value.isEmpty()) {
            Box(
                modifier = Modifier.fillMaxSize(),
                contentAlignment = Alignment.Center
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(16.dp)
                ) {
                    Icon(
                        imageVector = androidx.compose.material.icons.Icons.Default.FavoriteBorder,
                        contentDescription = "No matches",
                        tint = VowColors.OnSurfaceMuted,
                        modifier = Modifier.size(64.dp)
                    )
                    Text("No matches yet", fontSize = 20.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnSurface)
                    Text("Start liking profiles to find your match!", fontSize = 16.sp, color = VowColors.OnSurfaceVariant, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                }
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp)
            ) {
                items(matches.value) { match ->
                    MatchCard(
                        match = match,
                        onClick = { onMatchClick(match.id) }
                    )
                }
            }
        }
    }
}

@Composable
fun MatchCard(
    match: Match,
    onClick: () -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = VowShapes.medium,
        colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.Surface),
        onClick = onClick
    ) {
        Row(
            modifier = Modifier.padding(12.dp)
        ) {
            // User photo
            AsyncImage(
                model = match.user.getMainPhotoUrl() ?: "",
                contentDescription = match.user.name,
                modifier = Modifier.size(60.dp).clip(VowShapes.medium),
                contentScale = androidx.compose.foundation.layout.ContentScale.Crop
            )

            androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(12.dp))

            // User info
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Row(
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Text(
                        text = "${match.user.name}, ${match.user.getAge()}",
                        fontSize = 16.sp,
                        fontWeight = androidx.compose.ui.text.font.FontWeight.Medium,
                        color = VowColors.OnBackground
                    )
                    if (match.unreadCount > 0) {
                        Box(
                            modifier = Modifier
                                .width(20.dp)
                                .height(20.dp)
                                .background(VowColors.Primary, VowShapes.circle)
                        ) {
                            androidx.compose.foundation.layout.Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .align(Alignment.Center)
                            ) {
                                Text(
                                    text = match.unreadCount.toString(),
                                    fontSize = 10.sp,
                                    fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
                                    color = VowColors.OnPrimary,
                                    textAlign = androidx.compose.ui.text.style.TextAlign.Center
                                )
                            }
                        }
                    }
                }

                match.lastMessage?.let { lastMessage ->
                    Text(
                        text = lastMessage.content,
                        fontSize = 14.sp,
                        color = VowColors.OnSurfaceVariant,
                        maxLines = 1,
                        overflow = androidx.compose.ui.text.TextOverflow.Ellipsis
                    )
                }
            }

            // Time
            Column(
                horizontalAlignment = Alignment.End
            ) {
                match.lastMessage?.let { msg ->
                    Text(
                        text = formatTime(msg.createdAt),
                        fontSize = 12.sp,
                        color = VowColors.OnSurfaceMuted
                    )
                }
            }
        }
    }
}

@Composable
fun MatchDetailScreen(
    matchId: String,
    onChatClick: () -> Unit
) {
    val match = remember { getMockMatch(matchId) }

    Column(
        modifier = Modifier.fillMaxSize(),
        verticalArrangement = Arrangement.Top
    ) {
        // Top bar
        Row(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            androidx.compose.material3.IconButton(onClick = { /* navigate back */ }) {
                Icon(androidx.compose.material.icons.Icons.Default.ArrowBack, "Back", tint = VowColors.OnBackground, modifier = Modifier.size(24.dp))
            }
            androidx.compose.foundation.layout.Spacer(modifier = Modifier.weight(1f))
            Text("Match Details", fontSize = 20.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnBackground)
            androidx.compose.foundation.layout.Spacer(modifier = Modifier.weight(1f))
            androidx.compose.material3.IconButton(onClick = { /* unmatch */ }) {
                Icon(androidx.compose.material.icons.Icons.Default.MoreVert, "More", tint = VowColors.OnSurface, modifier = Modifier.size(24.dp))
            }
        }

        // Profile
        androidx.compose.foundation.lazy.LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = androidx.compose.foundation.layout.PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            item {
                // Photos
                androidx.compose.foundation.lazy.LazyRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    items(match.user.photos) { photo ->
                        AsyncImage(
                            model = photo.url,
                            contentDescription = "${match.user.name}'s photo",
                            modifier = Modifier
                                .width(200.dp)
                                .height(300.dp)
                                .clip(VowShapes.medium),
                            contentScale = androidx.compose.foundation.layout.ContentScale.Crop
                        )
                    }
                }
            }

            item {
                // Info
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(
                        horizontalArrangement = Arrangement.SpaceBetween
                    ) {
                        Text("${match.user.name}, ${match.user.getAge()}", fontSize = 24.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold, color = VowColors.OnBackground)
                        if (match.user.isVerified) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(androidx.compose.material.icons.Icons.Default.Verified, "", tint = VowColors.VerifiedBlue, modifier = Modifier.size(20.dp))
                                Text("Verified", fontSize = 14.sp, color = VowColors.VerifiedBlue)
                            }
                        }
                    }

                    match.user.bio?.let { bio ->
                        Text(bio, fontSize = 16.sp, color = VowColors.OnSurface)
                    }

                    // Interests
                    if (match.user.interests.isNotEmpty()) {
                        androidx.compose.material3.Text(text = "Interests", fontSize = 16.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnBackground)
                        androidx.compose.foundation.lazy.LazyRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            items(match.user.interests) { interest ->
                                androidx.compose.material3.Chip(
                                    onClick = { },
                                    colors = androidx.compose.material3.ChipDefaults.chipColors(containerColor = VowColors.SurfaceVariant)
                                ) {
                                    Text(interest, fontSize = 14.sp)
                                }
                            }
                        }
                    }

                    // Values
                    if (match.user.values.isNotEmpty()) {
                        androidx.compose.material3.Text(text = "Values", fontSize = 16.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnBackground)
                        androidx.compose.foundation.lazy.LazyRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            items(match.user.values) { value ->
                                androidx.compose.material3.Chip(
                                    onClick = { },
                                    colors = androidx.compose.material3.ChipDefaults.chipColors(containerColor = VowColors.Secondary.copy(alpha = 0.1f), contentColor = VowColors.Secondary)
                                ) {
                                    Text(value, fontSize = 14.sp)
                                }
                            }
                        }
                    }

                    // Family goals
                    VStack(spacing = 8.dp) {
                        Text("Family Goals: ${match.user.familyGoals.value.capitalize()}", fontSize = 14.sp, color = VowColors.OnSurface)
                        Text("Children: ${when (match.user.wantChildren) {
                            com.vow.app.data.model.WantChildren.YES -> "Yes, definitely"
                            com.vow.app.data.model.WantChildren.MAYBE -> "Maybe someday"
                            com.vow.app.data.model.WantChildren.NOT_SURE -> "Not sure"
                            com.vow.app.data.model.WantChildren.NO -> "No, don't want"
                        }}", fontSize = 14.sp, color = VowColors.OnSurface)
                        Text("Relationship: ${when (match.user.relationshipType) {
                            com.vow.app.data.model.RelationshipType.SERIOUS -> "Serious, long-term"
                            com.vow.app.data.model.RelationshipType.MARRIAGE -> "Marriage-minded"
                            com.vow.app.data.model.RelationshipType.OPEN -> "Open to possibilities"
                        }}", fontSize = 14.sp, color = VowColors.OnSurface)
                    }
                }
            }
        }

        // Chat button
        Button(
            onClick = onChatClick,
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = VowColors.Primary)
        ) {
            Text("Start Conversation", fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnPrimary)
        }
    }
}

@Composable
fun VStack(
    modifier: Modifier = Modifier,
    spacing: androidx.compose.ui.unit.Dp = 0.dp,
    content: @Composable () -> Unit
) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(spacing), content = content)
}

fun formatTime(isoString: String): String {
    return try {
        val date = java.time.Instant.parse(isoString).atZone(java.time.ZoneId.systemDefault()).toLocalDateTime()
        val now = java.time.LocalDateTime.now()
        if (date.toLocalDate() == now.toLocalDate()) {
            date.format(java.time.format.DateTimeFormatter.ofPattern("HH:mm"))
        } else if (date.toLocalDate() == now.minusDays(1).toLocalDate()) {
            "Yesterday"
        } else {
            date.format(java.time.format.DateTimeFormatter.ofPattern("MMM d"))
        }
    } catch (e: Exception) {
        ""
    }
}

fun getMockMatches(): List<Match> {
    val mockUser = getMockUsers().first()
    return listOf(
        Match(
            id = "1",
            user = mockUser,
            createdAt = "2024-01-15T10:00:00Z",
            lastMessage = com.vow.app.data.model.Message(
                id = "1",
                matchId = "1",
                senderId = "1",
                content = "Hey! I saw you like hiking too 😊",
                type = com.vow.app.data.model.MessageType.TEXT,
                mediaUrl = null,
                isRead = false,
                createdAt = "2024-01-15T10:30:00Z"
            ),
            unreadCount = 2
        )
    )
}

fun getMockMatch(matchId: String): Match {
    val mockUser = getMockUsers().first()
    return Match(
        id = matchId,
        user = mockUser,
        createdAt = "2024-01-15T10:00:00Z",
        lastMessage = com.vow.app.data.model.Message(
            id = "1",
            matchId = matchId,
            senderId = "1",
            content = "Hey! I saw you like hiking too 😊",
            type = com.vow.app.data.model.MessageType.TEXT,
            mediaUrl = null,
            isRead = false,
            createdAt = "2024-01-15T10:30:00Z"
        ),
        unreadCount = 2
    )
}